import wordmark from './wordmark.json';

/**
 * Twiggy Genie identity: a twig with two leaves rising from a shallow bowl.
 * Same geometry as /public/brand/*.svg (generated from Inter outlines, no font dependency).
 */
const COLORS = {
  light: { leaf: '#647C68', bowl: '#26342B', twiggy: '#26342B', genie: '#647C68' },
  dark: { leaf: '#DCE5D7', bowl: '#FFFEFA', twiggy: '#FFFEFA', genie: '#DCE5D7' },
};

function MarkPaths({ leaf, bowl }: { leaf: string; bowl: string }) {
  return (
    <>
      <path d="M24.2 30.5C24 23.5 24.8 16.8 28.4 9.6" fill="none" stroke={leaf} strokeWidth="2.4" strokeLinecap="round" />
      <path d="M24.4 21.6C18.6 21.9 14.9 18.4 14.2 12.9C19.8 12.9 23.6 16.1 24.4 21.6Z" fill={leaf} />
      <path d="M26.2 15.4C30.4 15 34 12 35.2 7.2C30.4 7.3 27.1 10.4 26.2 15.4Z" fill={leaf} />
      <path d="M8.5 30.5H39.5" stroke={bowl} strokeWidth="2.4" strokeLinecap="round" />
      <path d="M11.5 30.5C12.6 36.9 17.7 40.8 24 40.8S35.4 36.9 36.5 30.5" fill="none" stroke={bowl} strokeWidth="2.4" strokeLinecap="round" />
    </>
  );
}

export function LogoMark({ size = 28, tone = 'light', className = '' }: { size?: number; tone?: 'light' | 'dark'; className?: string }) {
  const c = COLORS[tone];
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className={className} aria-hidden>
      <MarkPaths leaf={c.leaf} bowl={c.bowl} />
    </svg>
  );
}

export function Logo({ height = 32, tone = 'light', className = '' }: { height?: number; tone?: 'light' | 'dark'; className?: string }) {
  const c = COLORS[tone];
  return (
    <svg viewBox={`0 0 ${wordmark.width} 48`} height={height} width={(height * wordmark.width) / 48} className={className} role="img" aria-label="Twiggy Genie">
      <MarkPaths leaf={c.leaf} bowl={c.bowl} />
      <g transform={`translate(${wordmark.tx} ${wordmark.ty})`}>
        <path d={wordmark.twiggy} fill={c.twiggy} />
        <path d={wordmark.genie} fill={c.genie} />
      </g>
    </svg>
  );
}
