/**
 * The official dataset has no photographs. Rather than show stock photos that would
 * misrepresent real restaurants, each cuisine gets a calm, consistent colour tile from
 * the sage palette with the restaurant's initials.
 */
const TONE: Record<string, { bg: string; fg: string }> = {
  'North Indian': { bg: '#DCE5D7', fg: '#3D4B41' },
  'South Indian': { bg: '#E6EADB', fg: '#4A5A43' },
  Biryani: { bg: '#EFE6D6', fg: '#6E5634' },
  Chinese: { bg: '#EADFD9', fg: '#6B4943' },
  'Street Food': { bg: '#F0E8D4', fg: '#6C5A2F' },
  Healthy: { bg: '#DDE8DA', fg: '#3F5E45' },
  Desserts: { bg: '#EFE3E1', fg: '#6E4A50' },
  Seafood: { bg: '#DCE6E4', fg: '#3D5853' },
};

export function RestaurantCover({ cuisine, name, size = 'md', closed }: { cuisine: string; name: string; size?: 'sm' | 'md' | 'lg'; closed?: boolean }) {
  const t = TONE[cuisine] ?? { bg: '#EEF1E8', fg: '#3D4B41' };
  const initials = name.replace(/\d+/g, '').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2);
  const h = size === 'lg' ? 'h-36 md:h-44' : size === 'sm' ? 'h-12 w-12' : 'h-28';
  return (
    <div className={`relative flex items-end overflow-hidden ${size === 'sm' ? 'rounded-md' : 'rounded-t-[7px]'} ${h} ${closed ? 'opacity-60' : ''}`} style={{ background: t.bg }} aria-hidden>
      {size === 'sm' ? (
        <span className="m-auto text-sm font-semibold" style={{ color: t.fg }}>{initials}</span>
      ) : (
        <div className="flex w-full items-end justify-between px-4 pb-3">
          <span className="text-3xl font-semibold tracking-tight" style={{ color: t.fg }}>{initials}</span>
          <span className="text-[11px] font-medium uppercase tracking-wider" style={{ color: t.fg, opacity: 0.75 }}>{cuisine}</span>
        </div>
      )}
    </div>
  );
}
