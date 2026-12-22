/**
 * Canonical allergen vocabulary. The dataset uses exactly these seven codes; user input
 * ("peanuts", "nuts", "milk", "prawns" …) is normalised onto them. Unknown words are kept
 * verbatim (lower-cased) so that a declared allergen is never silently dropped: a dish is
 * only considered safe for an unknown allergen if the allergen code is absent from its list
 * AND its name does not mention the word.
 */
export const CANONICAL_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish'] as const;
export type CanonicalAllergen = (typeof CANONICAL_ALLERGENS)[number];

const SYNONYMS: Record<string, CanonicalAllergen> = {
  gluten: 'gluten', wheat: 'gluten', maida: 'gluten', atta: 'gluten', celiac: 'gluten', coeliac: 'gluten',
  tree_nut: 'tree_nut', tree_nuts: 'tree_nut', treenut: 'tree_nut', treenuts: 'tree_nut', 'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut',
  cashew: 'tree_nut', cashews: 'tree_nut', kaju: 'tree_nut', badam: 'tree_nut', pistachio: 'tree_nut',
  pistachios: 'tree_nut', walnut: 'tree_nut', walnuts: 'tree_nut',
  peanut: 'peanut', peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut', moongphali: 'peanut',
  soy: 'soy', soya: 'soy', soybean: 'soy', soybeans: 'soy', 'soy sauce': 'soy',
  dairy: 'dairy', milk: 'dairy', lactose: 'dairy', paneer: 'dairy', cheese: 'dairy', ghee: 'dairy',
  butter: 'dairy', cream: 'dairy', curd: 'dairy', yogurt: 'dairy', yoghurt: 'dairy', doodh: 'dairy',
  egg: 'egg', eggs: 'egg', anda: 'egg',
  shellfish: 'shellfish', prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', shrimps: 'shellfish',
  crab: 'shellfish', crabs: 'shellfish', lobster: 'shellfish', jhinga: 'shellfish', seafood: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const k = raw.trim().toLowerCase().replace(/[-\s]+/g, ' ');
  return SYNONYMS[k] ?? SYNONYMS[k.replace(/ /g, '_')] ?? k.replace(/ /g, '_');
}

/**
 * Words that cover more than one allergen. Someone who says "nuts" almost always means peanuts too
 * (botanically a legume), so a broad word expands to every code it could mean: safer to over-avoid.
 */
const BROAD: Record<string, CanonicalAllergen[]> = {
  nut: ['tree_nut', 'peanut'], nuts: ['tree_nut', 'peanut'], 'all nuts': ['tree_nut', 'peanut'], 'any nuts': ['tree_nut', 'peanut'],
  'nut allergy': ['tree_nut', 'peanut'], 'dry fruits': ['tree_nut'],
};

export function normalizeAllergens(list: readonly string[] | null | undefined): string[] {
  if (!list) return [];
  const out = list.flatMap((raw) => BROAD[raw.trim().toLowerCase().replace(/[-_\s]+/g, ' ')] ?? [normalizeAllergen(raw)]);
  return [...new Set(out.filter((a) => a.length > 0 && a.length <= 40))].sort();
}

export const isCanonicalAllergen = (a: string): a is CanonicalAllergen =>
  (CANONICAL_ALLERGENS as readonly string[]).includes(a);

/**
 * Name keywords that indicate an allergen even if the metadata list omitted it.
 * Used as a second, independent signal (defence in depth). The audit found the dataset
 * metadata consistent with names, so this never contradicts it today.
 */
export const NAME_ALLERGEN_HINTS: Record<CanonicalAllergen, RegExp> = {
  shellfish: /\b(prawn|shrimp|crab|lobster|jhinga)/i,
  egg: /\b(egg|omelette?|anda)\b/i,
  dairy: /\b(paneer|cheese|butter|cream|ghee|kulfi|lassi|milk|curd|raita|rasmalai|kheer|makhani)\b/i,
  peanut: /\b(peanut|groundnut|chikki)\b/i,
  tree_nut: /\b(cashew|kaju|almond|badam|pista|pistachio|walnut)\b/i,
  gluten: /\b(naan|roti|paratha|noodle|pasta|bread|kulcha|bhature|bhatura|brownie)\b/i,
  soy: /\b(soya?|tofu|schezwan|manchurian)\b/i,
};
