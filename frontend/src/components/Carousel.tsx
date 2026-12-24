import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useGlide } from '../animations/hooks/useGlide';

/**
 * Accessible Glide.js carousel: real prev/next buttons that disable at the ends,
 * touch/drag swiping, and arrow keys while the region has focus.
 */
export function Carousel<T>({ title, subtitle, items, options, render, getKey, srOnlyTitle, controlsIn }: {
  title: string;
  /** Keep the heading for screen readers when the page already shows its own section heading. */
  srOnlyTitle?: boolean;
  subtitle?: string;
  items: T[];
  options: Record<string, unknown>;
  render: (item: T) => ReactNode;
  getKey: (item: T) => string;
  /** Render the prev/next buttons into this element (e.g. a filter row above) instead of a row of their own. */
  controlsIn?: HTMLElement | null;
}) {
  const g = useGlide(options, items.length);
  if (items.length === 0) return null;
  const controls = (
    <div className="flex gap-1.5">
      <button type="button" className="glide-arrow" onClick={g.prev} disabled={!g.canPrev} aria-label={`Previous ${title}`}><ChevronLeft className="size-4" /></button>
      <button type="button" className="glide-arrow" onClick={g.next} disabled={!g.canNext} aria-label={`Next ${title}`}><ChevronRight className="size-4" /></button>
    </div>
  );
  const heading = (
    <div>
      <h2 className={srOnlyTitle ? 'sr-only' : 'text-lg text-ink'}>{title}</h2>
      {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
    </div>
  );
  return (
    <section aria-roledescription="carousel" aria-label={title} className="space-y-3">
      {controlsIn ? (
        <>
          {srOnlyTitle ? heading : <div className="flex items-end gap-4">{heading}</div>}
          {createPortal(controls, controlsIn)}
        </>
      ) : (
        <div className={`flex items-end gap-4 ${srOnlyTitle ? 'justify-end' : 'justify-between'}`}>
          {heading}
          {controls}
        </div>
      )}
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
