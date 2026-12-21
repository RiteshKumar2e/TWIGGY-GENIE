import { useRef, type DependencyList } from 'react';
import { useGSAP } from '../gsap/presets';
import { enter } from '../gsap/transitions';

/**
 * Staggered entrance for children marked with [data-reveal] inside the returned ref.
 * useGSAP scopes selectors to the container and reverts every tween on unmount.
 * Re-runs when `deps` change (e.g. new search results), animating only new elements.
 */
export function useReveal<T extends HTMLElement = HTMLDivElement>(deps: DependencyList = [], selector = '[data-reveal]:not([data-revealed])') {
  const ref = useRef<T>(null);
  useGSAP(
    () => {
      const els = ref.current?.querySelectorAll<HTMLElement>(selector);
      if (!els?.length) return;
      els.forEach((el) => el.setAttribute('data-revealed', ''));
      enter(els);
    },
    { scope: ref, dependencies: [...deps] },
  );
  return ref;
}
