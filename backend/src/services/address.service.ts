/**
 * Saved delivery addresses. Every query is scoped to the signed-in user: another user's address
 * id behaves exactly like an unknown one (NOT_FOUND).
 *
 * Selecting an address copies it into the profile's delivery fields, which the cart, ETA,
 * tracking and MCP tools already read, and bumps the cart version in the same batch, so any
 * outstanding order confirmation stops working and checkout must preview again.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import type { ADDRESS_LABELS } from '../db/schema.js';
import { normalizeCity, SUPPORTED_CITIES } from '../domain/eta.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';

export interface AddressInput {
  label: (typeof ADDRESS_LABELS)[number];
  recipientName: string;
  phone?: string | null;
  addressLine: string;
  city: string;
  lat?: number | null;
  lng?: number | null;
  instructions?: string | null;
}

type AddressRow = typeof schema.userAddresses.$inferSelect;

export const addressJson = (a: AddressRow, selectedId: string | null) => ({
  address_id: a.id,
  label: a.label,
  recipient_name: a.recipientName,
  phone: a.phone,
  address_line: a.addressLine,
  city: a.city,
  lat: a.lat,
  lng: a.lng,
  pinned: a.lat !== null && a.lng !== null,
  instructions: a.instructions,
  selected: a.id === selectedId,
  updated_at: new Date(a.updatedAt).toISOString(),
});

function cleanCity(raw: string): string {
  const city = normalizeCity(raw);
  if (!city || !(SUPPORTED_CITIES as readonly string[]).includes(city)) {
    throw new AppError('VALIDATION_ERROR', `Twiggy delivers in ${SUPPORTED_CITIES.join(', ')}.`);
  }
  return city;
}

async function owned(userId: string, addressId: string): Promise<AddressRow> {
  const row = await db.select().from(schema.userAddresses)
    .where(and(eq(schema.userAddresses.id, addressId), eq(schema.userAddresses.userId, userId))).get();
  if (!row) throw new AppError('NOT_FOUND', 'Address not found.');
  return row;
}

async function selectedId(userId: string): Promise<string | null> {
  const p = await db.select({ id: schema.userProfiles.selectedAddressId }).from(schema.userProfiles).where(eq(schema.userProfiles.userId, userId)).get();
  return p?.id ?? null;
}

export async function listAddresses(userId: string) {
  const [rows, sel, profile] = await Promise.all([
    db.select().from(schema.userAddresses).where(eq(schema.userAddresses.userId, userId)).orderBy(desc(schema.userAddresses.updatedAt)).all(),
    selectedId(userId),
    db.select({ city: schema.userProfiles.city, address: schema.userProfiles.deliveryAddress, name: schema.userProfiles.displayName })
      .from(schema.userProfiles).where(eq(schema.userProfiles.userId, userId)).get(),
  ]);
  return {
    addresses: rows.map((r) => addressJson(r, sel)),
    selected_address_id: sel,
    // What the cart uses when no saved address is selected (set on the profile page).
    profile_address: profile && !sel ? { city: profile.city, address_line: profile.address, recipient_name: profile.name } : null,
  };
}

/** Copies an address into the profile delivery fields and invalidates outstanding confirmations. */
async function applySelection(userId: string, a: AddressRow) {
  const now = Date.now();
  await db.batch([
    db.update(schema.userProfiles).set({
      city: a.city, deliveryAddress: a.addressLine, deliveryLat: a.lat, deliveryLng: a.lng, selectedAddressId: a.id, updatedAt: now,
    }).where(eq(schema.userProfiles.userId, userId)),
    db.update(schema.carts).set({ version: sql`${schema.carts.version} + 1`, updatedAt: now }).where(eq(schema.carts.userId, userId)),
  ]);
}

export async function createAddress(userId: string, input: AddressInput, select = true) {
  const count = await db.select({ n: sql<number>`count(*)` }).from(schema.userAddresses).where(eq(schema.userAddresses.userId, userId)).get();
  if ((count?.n ?? 0) >= 20) throw new AppError('VALIDATION_ERROR', 'You can save up to 20 addresses. Remove one first.');
  const now = Date.now();
  const row: AddressRow = {
    id: newId('adr'),
    userId,
    label: input.label,
    recipientName: input.recipientName.trim(),
    phone: input.phone?.trim() || null,
    addressLine: input.addressLine.trim(),
    city: cleanCity(input.city),
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    instructions: input.instructions?.trim() || null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(schema.userAddresses).values(row);
  if (select) await applySelection(userId, row);
  return listAddresses(userId);
}

export async function updateAddress(userId: string, addressId: string, input: AddressInput) {
  const current = await owned(userId, addressId);
  const next: AddressRow = {
    ...current,
    label: input.label,
    recipientName: input.recipientName.trim(),
    phone: input.phone?.trim() || null,
    addressLine: input.addressLine.trim(),
    city: cleanCity(input.city),
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    instructions: input.instructions?.trim() || null,
    updatedAt: Date.now(),
  };
  await db.update(schema.userAddresses).set(next)
    .where(and(eq(schema.userAddresses.id, addressId), eq(schema.userAddresses.userId, userId)));
  // Editing the address in use changes where the order goes: re-apply it.
  if ((await selectedId(userId)) === addressId) await applySelection(userId, next);
  return listAddresses(userId);
}

export async function selectAddress(userId: string, addressId: string) {
  await applySelection(userId, await owned(userId, addressId));
  return listAddresses(userId);
}

export async function deleteAddress(userId: string, addressId: string) {
  await owned(userId, addressId);
  if ((await selectedId(userId)) === addressId) {
    throw new AppError('VALIDATION_ERROR', 'This address is selected for delivery. Choose another address first.');
  }
  await db.delete(schema.userAddresses).where(and(eq(schema.userAddresses.id, addressId), eq(schema.userAddresses.userId, userId)));
  return listAddresses(userId);
}

/** The selected address, for copying onto an order. Null when the profile address is in use. */
export async function selectedAddressFor(userId: string, addressId: string | null): Promise<AddressRow | null> {
  if (!addressId) return null;
  return (await db.select().from(schema.userAddresses)
    .where(and(eq(schema.userAddresses.id, addressId), eq(schema.userAddresses.userId, userId))).get()) ?? null;
}
