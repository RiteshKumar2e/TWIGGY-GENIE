import { useEffect, useRef, useState } from 'react';
import Glide from '@glidejs/glide';
import { prefersReducedMotion } from '../gsap/presets';

/**
 * Mounts a Glide.js carousel on the returned ref and destroys it on unmount or when the
 * slide count changes. Exposes real prev/next state so arrow buttons disable at the ends.
 */
export function useGlide(options: Record<string, unknown>, slideCount: number) {
  const ref = useRef<HTMLDivElement>(null);
  const glide = useRef<InstanceType<typeof Glide> | null>(null);
  const [index, setIndex] = useState(0);
  const [perView, setPerView] = useState(1);

  useEffect(() => {
    if (!ref.current || slideCount === 0) return;
    const g = new Glide(ref.current, { ...options, animationDuration: prefersReducedMotion() ? 0 : (options.animationDuration as number) });
    g.on(['mount.after', 'run.after', 'resize'], () => {
      setIndex(g.index);
      setPerView(Number(g.settings.perView) || 1);
    });
    g.mount();
    glide.current = g;
    return () => {
      g.destroy();
      glide.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slideCount]);

  const canPrev = index > 0;
  const canNext = index + Math.floor(perView) < slideCount;
  return {
    ref,
    canPrev,
    canNext,
    prev: () => glide.current?.go('<'),
    next: () => glide.current?.go('>'),
    /** Keyboard support when the carousel region has focus. */
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowLeft') glide.current?.go('<');
      if (e.key === 'ArrowRight') glide.current?.go('>');
    },
  };
}
