import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { api, bearer, evalUser, hasDb } from './helpers.js';

describe.skipIf(!hasDb)('auth & profiles', () => {
  const email = `user_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;

  it('signs up, logs in and reads the profile', async () => {
    const s = await api().post('/api/auth/signup').send({ email, password: 'correct-horse-9', name: 'Asha', city: 'bangalore', diet: 'jain', allergens: ['Peanuts'], budget: 600 });
    expect(s.status).toBe(201);
    expect(s.body.profile).toMatchObject({ city: 'Bengaluru', diet: 'jain', allergens: ['peanut'], budget: 600 });
    expect(s.body.profile).not.toHaveProperty('password_hash');
    const l = await api().post('/api/auth/login').send({ email, password: 'correct-horse-9' });
    expect(l.status).toBe(200);
    const me = await api().get('/api/me').set(bearer(l.body.token));
    expect(me.body.email).toBe(email);
  });

  it('rejects duplicate emails and invalid credentials with the same message for unknown users', async () => {
    expect((await api().post('/api/auth/signup').send({ email, password: 'correct-horse-9' })).status).toBe(409);
    const wrong = await api().post('/api/auth/login').send({ email, password: 'nope-nope-nope' });
    const unknown = await api().post('/api/auth/login').send({ email: `x${email}`, password: 'nope-nope-nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('validates signup input', async () => {
    const r = await api().post('/api/auth/signup').send({ email: 'not-an-email', password: 'short' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects unauthenticated, malformed, forged and expired tokens', async () => {
    expect((await api().get('/api/me')).status).toBe(401);
    expect((await api().get('/api/me').set(bearer('garbage'))).status).toBe(401);
    const forged = jwt.sign({ tv: 0, kind: 'standard' }, 'some-other-secret-some-other-secret!!', { subject: 'usr_x', issuer: 'twiggy-genie', audience: 'twiggy-api' });
    expect((await api().get('/api/me').set(bearer(forged))).status).toBe(401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"usr_x","tv":0}').toString('base64url')}.`;
    expect((await api().get('/api/me').set(bearer(none))).status).toBe(401);
    const expired = jwt.sign({ tv: 0, kind: 'standard', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!, { subject: 'usr_x', issuer: 'twiggy-genie', audience: 'twiggy-api' });
    const r = await api().get('/api/me').set(bearer(expired));
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('logout revokes existing tokens', async () => {
    const l = await api().post('/api/auth/login').send({ email, password: 'correct-horse-9' });
    expect((await api().post('/api/auth/logout').set(bearer(l.body.token))).status).toBe(204);
    expect((await api().get('/api/me').set(bearer(l.body.token))).status).toBe(401);
  });

  it('updates profile preferences', async () => {
    const t = await evalUser({ diet: 'veg' });
    const r = await api().patch('/api/me').set(bearer(t)).send({ diet: 'eggetarian', allergens: ['milk'], budget: 450, delivery_address: '12 MG Road' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ diet: 'eggetarian', allergens: ['dairy'], budget: 450, delivery_address: '12 MG Road' });
    expect((await api().patch('/api/me').set(bearer(t)).send({ user_id: 'usr_someone_else' })).status).toBe(400);
  });
});

describe.skipIf(!hasDb)('POST /api/eval/token contract', () => {
  it('returns exactly {token} and creates a fresh, isolated user each time', async () => {
    const body = { diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 };
    const a = await api().post('/api/eval/token').send(body);
    const b = await api().post('/api/eval/token').send(body);
    expect(a.status).toBe(200);
    expect(Object.keys(a.body)).toEqual(['token']);
    expect(a.body.token).not.toBe(b.body.token);
    const pa = await api().get('/api/me').set(bearer(a.body.token));
    const pb = await api().get('/api/me').set(bearer(b.body.token));
    expect(pa.body).toMatchObject({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, kind: 'eval' });
    expect(pa.body.user_id).not.toBe(pb.body.user_id);
  });

  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('accepts diet %s', async (diet) => {
    expect((await api().post('/api/eval/token').send({ diet, allergens: [], city: 'Mumbai' })).status).toBe(200);
  });

  it('rejects invalid diets', async () => {
    expect((await api().post('/api/eval/token').send({ diet: 'vegan', allergens: [], city: 'Mumbai' })).status).toBe(400);
  });
});
