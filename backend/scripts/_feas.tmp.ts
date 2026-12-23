import { loadDataset } from './lib/dataset.js';
const { dishes, restaurants, intents } = loadDataset();
const byId = new Map(dishes.map((d) => [d.id, d]));
const cityOf = new Map(restaurants.map((r) => [r.id, r.city]));
const SWEET = /gulab|halwa|kheer|rasmalai|jalebi|barfi|ladoo|laddu|kulfi|ice cream|brownie|cake|pastry|dessert|payasam|mysore pak|rasgulla|sandesh|shrikhand|phirni|pudding|mousse|sundae|cookie|chikki|basundi|falooda|modak/i;
const baseName = (n: string) => n.replace(/\s*\(.*?\)\s*/g, ' ').trim().toLowerCase();
const NAMES = [...new Set(dishes.map((d) => baseName(d.name)))].sort((a, b) => b.length - a.length);
const dietOk = (diet: string, d: any) => diet === 'nonveg' ? true : diet === 'eggetarian' ? d.veg_type !== 'nonveg' : diet === 'veg' ? d.veg_type === 'veg' : d.veg_type === 'veg' && d.jain_friendly;
for (const i of intents) {
  const t = i.text.toLowerCase(); const named = NAMES.find((n) => t.includes(n));
  const m = named ? (x: string) => baseName(x) === named : /\bdessert|\bsweet/.test(t) ? (x: string) => SWEET.test(x) : null;
  if (!m) continue;
  const cap = Math.min(...[(i.expect as any).max_total, i.profile.budget].filter((x) => typeof x === 'number'));
  const n = dishes.filter((d) => m(d.name) && cityOf.get(d.restaurant_id) === i.profile.city && dietOk(i.profile.diet, d) && Array.isArray(d.allergens) && !i.profile.allergens.some((a) => d.allergens!.includes(a)) && (!Number.isFinite(cap) || d.price + 30 <= cap)).length;
  console.log(`#${i.id} ${i.profile.city} "${i.text}" → ${named ?? 'dessert'}: ${n}`);
}
void byId;
