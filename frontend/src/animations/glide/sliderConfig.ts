/** Shared Glide.js settings: slides snap, swipe on touch, no autoplay (nothing moves on its own). */
export const SLIDER_BASE = {
  type: 'slider' as const,
  bound: true,
  rewind: false,
  gap: 16,
  perView: 4,
  swipeThreshold: 40,
  dragThreshold: 60,
  animationDuration: 380,
  animationTimingFunc: 'cubic-bezier(0.25, 0.8, 0.25, 1)',
  keyboard: false, // arrow keys handled per carousel when it has focus, not globally
};

export const RESTAURANT_SLIDER = { ...SLIDER_BASE, perView: 4, breakpoints: { 1280: { perView: 3 }, 900: { perView: 2 }, 560: { perView: 1.25 } } };
export const CUISINE_SLIDER = { ...SLIDER_BASE, gap: 12, perView: 6, breakpoints: { 1280: { perView: 5 }, 900: { perView: 4 }, 560: { perView: 2.4 } } };
export const DISH_SLIDER = { ...SLIDER_BASE, perView: 4, breakpoints: { 1280: { perView: 3 }, 900: { perView: 2 }, 560: { perView: 1.3 } } };
