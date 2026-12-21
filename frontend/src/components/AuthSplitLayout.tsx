import { useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Logo } from '../brand/Logo';
import { gsap, MOTION, motionAllowed, useGSAP } from '../animations/gsap/presets';

export interface AuthSplitLayoutProps {
  /** Editorial food photograph path under /public/images/ */
  imageSrc: string;
  /** Accessible alt text for the editorial photograph */
  imageAlt: string;
  /** Optional restrained eyebrow label over the visual panel */
  visualEyebrow?: string;
  /** Main editorial serif headline over the visual panel */
  visualHeadline: string;
  /** Supporting editorial sentence over the visual panel */
  visualCopy: string;
  /** Optional subtle eyebrow above the form heading */
  formEyebrow?: string;
  /** Main form heading */
  title: string;
  /** Supporting line directly below the form heading */
  subtitle: string;
  /** Primary form content */
  children: ReactNode;
  /** Footer link/prompt below the form (e.g. sign in / create account) */
  footer?: ReactNode;
  /** Whether to show the subtle back-to-home link in the top-right of the form column */
  showHomeLink?: boolean;
  /** Optional subtle note shown at the bottom of the page */
  metaNote?: ReactNode;
}

/**
 * Editorial split-screen authentication shell for Twiggy Genie.
 * - Desktop (lg+): Full-bleed sticky editorial photography on the left,
 *   open Warm Ivory form column on the right. No floating box or template grid.
 * - Mobile / Tablet (<lg): Compact solid brand header, cropped editorial banner,
 *   and prioritized authentication form with comfortable touch targets.
 */
export function AuthSplitLayout({
  imageSrc,
  imageAlt,
  visualEyebrow,
  visualHeadline,
  visualCopy,
  formEyebrow,
  title,
  subtitle,
  children,
  footer,
  showHomeLink = true,
  metaNote,
}: AuthSplitLayoutProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (!motionAllowed()) return;

      const tl = gsap.timeline({ defaults: { ease: MOTION.ease } });

      tl.fromTo(
        '[data-auth-image]',
        { scale: 1.035, opacity: 0.9 },
        { scale: 1, opacity: 1, duration: 0.85, ease: 'power2.out', clearProps: 'transform' },
        0,
      )
        .fromTo(
          '[data-auth-visual-copy]',
          { y: 14, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.55, stagger: 0.08, clearProps: 'transform,opacity' },
          0.12,
        )
        .fromTo(
          '[data-auth-form-item]',
          { y: 10, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.42, stagger: 0.055, clearProps: 'transform,opacity' },
          0.08,
        );
    },
    { scope: rootRef },
  );

  return (
    <div
      ref={rootRef}
      className="flex min-h-dvh w-full flex-col bg-surface text-ink lg:flex-row"
    >
      {/* Mobile & Tablet compact brand header */}
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-line bg-surface px-5 sm:px-8 lg:hidden">
        <Link
          to="/"
          aria-label="Twiggy Genie home"
          className="inline-flex items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
        >
          <Logo height={26} tone="light" />
        </Link>
        {showHomeLink && (
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted transition-colors hover:text-ink"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            Home
          </Link>
        )}
      </header>

      {/* Left Column — Editorial Food Photography */}
      <section
        aria-label="Brand visual"
        className="relative h-44 w-full shrink-0 overflow-hidden bg-ink sm:h-56 md:h-64 lg:sticky lg:top-0 lg:h-dvh lg:w-[49%] xl:w-[52%]"
      >
        <img
          data-auth-image
          src={imageSrc}
          alt={imageAlt}
          className="h-full w-full object-cover object-center"
          loading="eager"
          decoding="async"
        />

        {/* Restrained dark-forest scrims for crisp logo and typography legibility */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 hidden bg-gradient-to-b from-[#17211B]/65 via-transparent to-transparent lg:block lg:h-[30%]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[72%] bg-gradient-to-t from-[#16201A]/85 via-[#1C2821]/42 to-transparent lg:h-[58%]"
        />

        {/* Desktop top-left Twiggy Genie logo */}
        <div className="absolute left-8 top-7 z-10 hidden lg:block xl:left-10 xl:top-8">
          <Link
            to="/"
            aria-label="Twiggy Genie home"
            className="inline-flex items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFFEFA]"
          >
            <Logo height={30} tone="dark" />
          </Link>
        </div>

        {/* Bottom-left editorial copy */}
        <div className="absolute inset-x-0 bottom-0 z-10 px-5 pb-5 sm:px-8 sm:pb-6 lg:px-10 lg:pb-10 xl:px-12 xl:pb-12">
          {visualEyebrow && (
            <p
              data-auth-visual-copy
              className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[#DCE5D7] sm:mb-2 lg:mb-3"
            >
              {visualEyebrow}
            </p>
          )}
          <h2
            data-auth-visual-copy
            className="max-w-[18ch] font-[var(--font-editorial)] text-[1.45rem] font-normal leading-[1.15] tracking-[-0.015em] text-[#FFFEFA] sm:text-[1.85rem] lg:text-[2.55rem] xl:text-[2.95rem]"
            style={{ fontFamily: 'var(--font-editorial)' }}
          >
            {visualHeadline}
          </h2>
          <p
            data-auth-visual-copy
            className="mt-1.5 max-w-[40ch] text-[13px] leading-relaxed text-[#E7EDE3]/92 sm:mt-2 sm:text-sm lg:mt-3 lg:text-[0.95rem]"
          >
            {visualCopy}
          </p>
        </div>
      </section>

      {/* Right Column — Authentication Form */}
      <main className="flex flex-1 flex-col justify-between bg-surface">
        {/* Desktop quiet top bar */}
        <div className="hidden items-center justify-end px-8 pt-7 lg:flex xl:px-12 xl:pt-8">
          {showHomeLink ? (
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-sm text-xs font-medium text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              Back to Twiggy Genie
            </Link>
          ) : (
            <span className="h-5" aria-hidden="true" />
          )}
        </div>

        {/* Form region */}
        <div className="flex flex-1 items-center justify-center px-5 py-8 sm:px-8 sm:py-10 lg:px-12 lg:py-8 xl:px-16">
          <div className="w-full max-w-[420px]">
            <div data-auth-form-item className="mb-7 sm:mb-8">
              {formEyebrow && (
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-brand">
                  {formEyebrow}
                </p>
              )}
              <h1
                className="text-[1.85rem] font-normal leading-[1.16] tracking-[-0.02em] text-ink sm:text-[2.1rem]"
                style={{ fontFamily: 'var(--font-editorial)' }}
              >
                {title}
              </h1>
              <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted">{subtitle}</p>
            </div>

            <div data-auth-form-item>{children}</div>

            {footer && (
              <div
                data-auth-form-item
                className="mt-7 border-t border-line pt-5 text-center text-sm text-muted sm:text-left"
              >
                {footer}
              </div>
            )}
          </div>
        </div>

        {/* Subtle footer line */}
        <footer className="flex flex-col items-center justify-between gap-2 border-t border-line/70 px-5 py-4 text-xs text-muted sm:flex-row sm:px-8 lg:px-10 xl:px-12">
          <span>© {new Date().getFullYear()} Twiggy Genie</span>
          <div className="flex items-center gap-4">
            {metaNote ?? (
              <>
                <Link to="/privacy" className="transition-colors hover:text-ink">
                  Privacy
                </Link>
                <Link to="/terms" className="transition-colors hover:text-ink">
                  Terms
                </Link>
              </>
            )}
          </div>
        </footer>
      </main>
    </div>
  );
}
