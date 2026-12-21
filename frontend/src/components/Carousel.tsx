import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useGlide } from '../animations/hooks/useGlide';

/**
 * Accessible Glide.js carousel: real prev/next buttons that disable at the ends,
 * touch/drag swiping, and arrow keys while the region has focus.
 */
export function Carousel<T>({ title, subtitle, items, options, render, getKey }: {
  title: string;
  subtitle?: string;
  items: T[];
  options: Record<string, unknown>;
  render: (item: T) => ReactNode;
  getKey: (item: T) => string;
}) {
  const g = useGlide(options, items.length);
  if (items.length === 0) return null;
  return (
    <section aria-roledescription="carousel" aria-label={title} className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg text-ink">{title}</h2>
          {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
        </div>
        <div className="flex gap-1.5">
          <button type="button" className="glide-arrow" onClick={g.prev} disabled={!g.canPrev} aria-label={`Previous ${title}`}><ChevronLeft className="size-4" /></button>
          <button type="button" className="glide-arrow" onClick={g.next} disabled={!g.canNext} aria-label={`Next ${title}`}><ChevronRight className="size-4" /></button>
        </div>
      </div>
      <div ref={g.ref} className="glide" tabIndex={0} onKeyDown={g.onKeyDown}>
        <div className="glide__track" data-glide-el="track">
          <ul className="glide__slides">
            {items.map((it) => (
              <li key={getKey(it)} className="glide__slide">{render(it)}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
