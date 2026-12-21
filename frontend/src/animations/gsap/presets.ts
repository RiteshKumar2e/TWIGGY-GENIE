import gsap from 'gsap';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(useGSAP);

/** One motion language for the whole app: short, calm, no bounce. */
export const MOTION = {
  ease: 'power2.out',
  easeInOut: 'power2.inOut',
  fast: 0.18,
  base: 0.32,
  slow: 0.5,
  stagger: 0.04,
  distance: 8,
} as const;

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Skip non-essential motion on reduced-motion settings and low-end devices. */
export const motionAllowed = () => {
  if (prefersReducedMotion()) return false;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 8;
  return !(cores && cores <= 2);
};

export { gsap, useGSAP };
