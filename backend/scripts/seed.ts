import { sql } from 'drizzle-orm';
import { db, libsql, schema } from '../src/db/client.js';
import { normalizeAllergens } from '../src/domain/allergens.js';
import { normalizeCity } from '../src/domain/eta.js';
import { loadDataset } from './lib/dataset.js';

/**
 * Idempotent dataset import. Upserts by the original dataset ids (R001…, D0001…), so it can
 * be rerun at any time. Invalid records are reported and make the script exit non-zero;
 * nothing is dropped silently and no missing attribute is invented.
 */
const { restaurants, dishes, invalid } = loadDataset();

const CHUNK = 100;
async function inChunks<T>(rows: T[], write: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await write(rows.slice(i, i + CHUNK));
}

await inChunks(restaurants, (chunk) =>
  db
    .insert(schema.restaurants)
    .values(
      chunk.map((r) => ({
        id: r.id, name: r.name, city: normalizeCity(r.city) ?? r.city, cuisine: r.cuisine, description: r.description,
        lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
      })),
    )
    .onConflictDoUpdate({
      target: schema.restaurants.id,
      set: {
        name: sql`excluded.name`, city: sql`excluded.city`, cuisine: sql`excluded.cuisine`, description: sql`excluded.description`,
        lat: sql`excluded.lat`, lng: sql`excluded.lng`, rating: sql`excluded.rating`, openHours: sql`excluded.open_hours`,
        isOpen: sql`excluded.is_open`, priceBand: sql`excluded.price_band`,
      },
    }),
);

await inChunks(dishes, (chunk) =>
  db
    .insert(schema.dishes)
    .values(
      chunk.map((d) => ({
        id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level, allergensJson: d.allergens === null ? null : JSON.stringify(normalizeAllergens(d.allergens)),
        price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
      })),
    )
    .onConflictDoUpdate({
      target: schema.dishes.id,
      set: {
        restaurantId: sql`excluded.restaurant_id`, name: sql`excluded.name`, vegType: sql`excluded.veg_type`,
        jainFriendly: sql`excluded.jain_friendly`, spiceLevel: sql`excluded.spice_level`, allergensJson: sql`excluded.allergens_json`,
        price: sql`excluded.price`, prepMinutes: sql`excluded.prep_minutes`, rating: sql`excluded.rating`,
      },
    }),
);

const counts = await libsql.execute('select (select count(*) from restaurants) r, (select count(*) from dishes) d');
console.log(`Seeded ${restaurants.length} restaurants and ${dishes.length} dishes. Database now has ${counts.rows[0]?.r} restaurants, ${counts.rows[0]?.d} dishes.`);
if (invalid.length) {
  console.error(`${invalid.length} invalid record(s) were NOT imported:`);
  for (const i of invalid) console.error(` - ${i.file}#${i.index} (${String(i.id)}): ${i.issues.join('; ')}`);
  process.exitCode = 1;
}
libsql.close();
