import { Router } from 'express';
import { z } from 'zod';
import { AVATAR_PREFERENCES, DIETS } from '../db/schema.js';
import { parse } from '../middleware/validate.js';
import { requireAuth, currentUser } from '../middleware/auth.js';
import { authLimiter, evalTokenLimiter } from '../middleware/rateLimit.js';
import { createEvalUser, demoLogin, getProfile, login, logout, signup, updateProfile } from '../services/user.service.js';
import { CITY_REFERENCE_POINTS, haversineKm, normalizeCity, SUPPORTED_CITIES } from '../domain/eta.js';
import { AppError } from '../lib/errors.js';

const allergens = z.array(z.string().trim().min(2).max(40)).max(15);
const city = z.string().trim().min(2).max(60);

const profileFields = {
  name: z.string().trim().min(1).max(80).optional(),
  city: city.optional(),
  delivery_address: z.string().trim().max(300).optional(),
  delivery_lat: z.number().min(-90).max(90).optional(),
  delivery_lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS).optional(),
  allergens: allergens.optional(),
  budget: z.number().int().positive().max(100000).optional(),
};

const SignupBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  // Honeypot: hidden from people, so only form-filling bots send a value.
  website: z.string().max(0, 'Signup could not be completed').optional(),
  ...profileFields,
});
const LoginBody = z.object({ email: z.string().trim().max(254), password: z.string().min(1).max(128) });

const ProfilePatch = z
  .object({
    name: z.string().trim().min(1).max(80).nullable().optional(),
    city: city.nullable().optional(),
    delivery_address: z.string().trim().max(300).nullable().optional(),
    delivery_lat: z.number().min(-90).max(90).nullable().optional(),
    delivery_lng: z.number().min(-180).max(180).nullable().optional(),
    diet: z.enum(DIETS).optional(),
    allergens: allergens.optional(),
    budget: z.number().int().positive().max(100000).nullable().optional(),
    /** Who comes out of the house on the delivery map; null clears the choice (neutral figure). */
    avatar_preference: z.enum(AVATAR_PREFERENCES).nullable().optional(),
  })
  .strict();

/** Exact evaluator contract: {diet, allergens, city, budget} → {token}. */
const EvalTokenBody = z.object({
  diet: z.enum(DIETS),
  allergens: allergens.default([]),
  // Aliases are accepted ("Bangalore", "Bombay"); a city Twiggy does not serve is a 400, not a user with no restaurants.
  city: city
    .transform((c) => normalizeCity(c) ?? c)
    .refine((c) => (SUPPORTED_CITIES as readonly string[]).includes(c), { message: `city must be one of: ${SUPPORTED_CITIES.join(', ')}` }),
  budget: z.number().positive().max(100000).nullable().optional(),
});

export const profileJson = (p: Awaited<ReturnType<typeof getProfile>>) => ({
  user_id: p.userId,
  email: p.email,
  kind: p.kind,
  role: p.role,
  name: p.displayName,
  city: p.city,
  delivery_address: p.deliveryAddress,
  delivery_lat: p.deliveryLat,
  delivery_lng: p.deliveryLng,
  diet: p.diet,
  allergens: p.allergens,
  budget: p.defaultBudget,
  avatar_preference: p.avatarPreference,
});

export function authRouter(): Router {
  const r = Router();

  r.post('/auth/signup', authLimiter, async (req, res) => {
    const b = parse(SignupBody, req.body);
    const out = await signup({
      email: b.email, password: b.password, displayName: b.name, city: b.city, deliveryAddress: b.delivery_address,
      deliveryLat: b.delivery_lat, deliveryLng: b.delivery_lng, diet: b.diet, allergens: b.allergens, defaultBudget: b.budget,
    });
    res.status(201).json({ token: out.token, expires_at: out.expiresAt, profile: profileJson(await getProfile(out.userId)) });
  });

  r.post('/auth/login', authLimiter, async (req, res) => {
    const b = parse(LoginBody, req.body);
    const out = await login(b.email, b.password, 'customer');
    res.json({ token: out.token, expires_at: out.expiresAt, profile: profileJson(await getProfile(out.userId)) });
  });

  // Hackathon demo: same tokens, same rules as any customer; rate-limited like login.
  r.post('/auth/demo', authLimiter, async (_req, res) => {
    const out = await demoLogin();
    res.json({ token: out.token, expires_at: out.expiresAt, profile: profileJson(await getProfile(out.userId)) });
  });

  r.post('/auth/logout', requireAuth, async (req, res) => {
    await logout(currentUser(req).id);
    res.status(204).end();
  });

  r.get('/me', requireAuth, async (req, res) => {
    res.json(profileJson(await getProfile(currentUser(req).id)));
  });

  r.patch('/me', requireAuth, async (req, res) => {
    const b = parse(ProfilePatch, req.body);
    // A delivery pin must come as a pair and sit inside the chosen (or saved) city, so tracking
    // never routes a rider to a location in another city.
    if ((b.delivery_lat == null) !== (b.delivery_lng == null)) throw new AppError('VALIDATION_ERROR', 'delivery_lat and delivery_lng must be set together.');
    if (b.delivery_lat != null && b.delivery_lng != null) {
      const city = b.city !== undefined ? normalizeCity(b.city) : (await getProfile(currentUser(req).id)).city;
      const ref = city ? CITY_REFERENCE_POINTS[city.toLowerCase()] : undefined;
      if (!ref) throw new AppError('VALIDATION_ERROR', 'Choose a supported city before saving a delivery location.');
      if (haversineKm(ref, { lat: b.delivery_lat, lng: b.delivery_lng }) > 60) {
        throw new AppError('VALIDATION_ERROR', `That location is not in ${city}. Pick a point in ${city} or change your city.`);
      }
    }
    const p = await updateProfile(currentUser(req).id, {
      displayName: b.name, city: b.city === undefined ? undefined : normalizeCity(b.city), deliveryAddress: b.delivery_address,
      deliveryLat: b.delivery_lat, deliveryLng: b.delivery_lng, diet: b.diet, allergens: b.allergens, defaultBudget: b.budget,
      avatarPreference: b.avatar_preference,
    });
    res.json(profileJson(p));
  });

  r.post('/eval/token', evalTokenLimiter, async (req, res) => {
    const b = parse(EvalTokenBody, req.body);
    const out = await createEvalUser({
      diet: b.diet,
      allergens: b.allergens,
      city: b.city,
      budget: b.budget == null ? null : Math.round(b.budget),
    });
    res.status(200).json({ token: out.token });
  });

  return r;
}
