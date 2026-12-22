import { useEffect, useState } from 'react';

/** Phones and small tablets in portrait. Desktop layouts start at 1024px and are never affected. */
export const MOBILE_QUERY = '(max-width: 767px)';

/** Tracks a CSS media query, for components that must render a different structure on small screens. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}
