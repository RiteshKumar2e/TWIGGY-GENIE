import { gsap, MOTION, motionAllowed } from './presets';

type Targets = gsap.TweenTarget;

/** Fade + small rise. Elements are always visible at the end, even if motion is off. */
export function enter(targets: Targets, opts: { stagger?: number; delay?: number; y?: number } = {}) {
  if (!motionAllowed()) return gsap.set(targets, { clearProps: 'opacity,transform' });
  return gsap.fromTo(
    targets,
    { autoAlpha: 0, y: opts.y ?? MOTION.distance },
    { autoAlpha: 1, y: 0, duration: MOTION.base, ease: MOTION.ease, stagger: opts.stagger ?? MOTION.stagger, delay: opts.delay ?? 0, clearProps: 'transform' },
  );
}

/** Brief background tint when a value changes (cart totals). Never blocks interaction. */
export function highlight(target: Element | null) {
  if (!target || !motionAllowed()) return;
  gsap.fromTo(target, { backgroundColor: 'rgba(168,185,163,0.35)' }, { backgroundColor: 'rgba(168,185,163,0)', duration: 0.9, ease: MOTION.ease });
}

/** Line item entering or leaving the cart. */
export function lineIn(target: Element) {
  if (!motionAllowed()) return;
  gsap.fromTo(target, { autoAlpha: 0, x: -6 }, { autoAlpha: 1, x: 0, duration: MOTION.base, ease: MOTION.ease, clearProps: 'transform' });
}

/** Order lifecycle: grow the progress rail to the current step. */
export function progressTo(target: Element | null, fraction: number) {
  if (!target) return;
  if (!motionAllowed()) {
    gsap.set(target, { scaleY: fraction });
    return;
  }
  gsap.to(target, { scaleY: fraction, duration: MOTION.slow, ease: MOTION.easeInOut, transformOrigin: 'top center' });
}

/** Order placed: a short, coordinated confirmation sequence (timeline). */
export function successTimeline(root: Element) {
  const tl = gsap.timeline();
  if (!motionAllowed()) return tl;
  const check = root.querySelector('[data-success-check]');
  const lines = root.querySelectorAll('[data-success-line]');
  if (check) tl.fromTo(check, { scale: 0.85, autoAlpha: 0 }, { scale: 1, autoAlpha: 1, duration: MOTION.base, ease: 'back.out(1.4)' });
  if (lines.length) tl.fromTo(lines, { autoAlpha: 0, y: 4 }, { autoAlpha: 1, y: 0, duration: MOTION.base, stagger: 0.06, ease: MOTION.ease, clearProps: 'transform' }, '-=0.1');
  return tl;
}
