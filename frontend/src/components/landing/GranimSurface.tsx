import { useEffect, useRef, type ReactNode } from 'react';
import { motionAllowed } from '../../animations/gsap/presets';
import { SAGE_STATES, SAGE_STATIC } from '../../animations/granim/sageSurface';

type GranimInstance = { destroy: () => void };

/**
 * A slow pale-sage gradient behind one panel. Granim is loaded only when this mounts, pauses
 * itself off-screen, and is skipped entirely (static gradient) for reduced motion.
 */
export function GranimSurface({ children, className = '' }: { children: ReactNode; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!motionAllowed() || !canvas.current) return;
    let g: GranimInstance | null = null;
    let cancelled = false;
    import('granim').then(({ default: Granim }) => {
      if (cancelled || !canvas.current) return;
      g = new Granim({
        element: canvas.current,
        direction: 'diagonal',
        isPausedWhenNotInView: true,
        stateTransitionSpeed: 1200,
        states: SAGE_STATES,
      }) as GranimInstance;
    });
    return () => {
      cancelled = true;
      g?.destroy();
    };
  }, []);
  return (
    <div className={`relative isolate overflow-hidden ${className}`} style={{ background: SAGE_STATIC }}>
      <canvas ref={canvas} aria-hidden className="absolute inset-0 -z-10 size-full" />
      {children}
    </div>
  );
}
