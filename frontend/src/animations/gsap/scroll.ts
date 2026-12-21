import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { gsap, MOTION, motionAllowed } from './presets';

gsap.registerPlugin(ScrollTrigger);

/**
 * Scroll-linked reveals for editorial sections. Plays once, then stays put: nothing is tied to
 * scroll position continuously, so reading is never fighting the page. Call inside useGSAP so the
 * triggers are reverted with the component.
 */
export function revealOnScroll(scope: Element, selector = '[data-scroll]'): (() => void) | undefined {
  const els = gsap.utils.toArray<HTMLElement>(selector, scope);
  if (!motionAllowed()) return;
  // Carousels mount, images and live data arrive: trigger positions must follow the real layout,
  // or a reveal could sit below where its content ended up and never fire.
  let timer = 0;
  const ro = new ResizeObserver(() => { clearTimeout(timer); timer = window.setTimeout(() => ScrollTrigger.refresh(), 120); });
  ro.observe(scope);
  for (const el of els) {
    const kind = el.dataset.scroll;
    const from =
      kind === 'image'
        ? { clipPath: 'inset(8% 6% 8% 6% round 10px)', scale: 1.04 }
        : kind === 'stagger'
          ? {}
          : { autoAlpha: 0, y: 18 };
    if (kind === 'stagger') {
      gsap.from(el.children, {
        autoAlpha: 0, y: 14, duration: MOTION.slow, ease: MOTION.ease, stagger: 0.07,
        scrollTrigger: { trigger: el, start: 'top 85%', once: true },
      });
      continue;
    }
    gsap.from(el, {
      ...from, duration: kind === 'image' ? 0.9 : MOTION.slow + 0.1, ease: kind === 'image' ? 'power3.out' : MOTION.ease,
      clearProps: 'clipPath,transform',
      scrollTrigger: { trigger: el, start: 'top 88%', once: true },
    });
  }
  return () => { clearTimeout(timer); ro.disconnect(); };
}

export { ScrollTrigger };
