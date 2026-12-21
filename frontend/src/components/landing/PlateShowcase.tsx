import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../../animations/gsap/presets';

const PlateScene = lazy(() => import('./PlateScene'));

const STILL = '/media/plate-still.jpg';
const ALT = 'A sage-glazed stoneware bowl of curry on an ivory plate, with curry leaves and green cardamom';

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** 3D only where it's cheap and wanted: wide screens, WebGL, no reduced motion or Save-Data, 4+ cores. */
function canRender3d() {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return (
    window.matchMedia('(min-width: 768px)').matches &&
    !conn?.saveData &&
    (navigator.hardwareConcurrency ?? 4) >= 4 &&
    webglAvailable()
  );
}

/**
 * The three.js scene is code-split and mounted only as the section nears the viewport, so it never
 * competes with the hero, search or navigation. Everyone else gets a photographic still of it.
 */
export function PlateShowcase() {
  const box = useRef<HTMLDivElement>(null);
  const [mount, setMount] = useState(false);
  const [ready, setReady] = useState(false);
  const [use3d] = useState(() => typeof window !== 'undefined' && canRender3d());

  useEffect(() => {
    if (!use3d || !box.current) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setMount(true); io.disconnect(); } }, { rootMargin: '300px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [use3d]);

  return (
    <div ref={box} className="relative aspect-[5/4] w-full overflow-hidden rounded-2xl bg-[radial-gradient(ellipse_at_50%_40%,#FFFEFA_0%,#EEF1E8_70%)]">
      <img
        src={STILL}
        alt={ALT}
        loading="lazy"
        className={`absolute inset-0 size-full object-cover transition-opacity duration-700 ${ready ? 'opacity-0' : 'opacity-100'}`}
      />
      {mount && (
        <Suspense fallback={null}>
          <div role="img" aria-label={ALT} className={`absolute inset-0 transition-opacity duration-700 ${ready ? 'opacity-100' : 'opacity-0'}`}>
            <PlateScene still={prefersReducedMotion()} onReady={() => setReady(true)} />
          </div>
        </Suspense>
      )}
    </div>
  );
}
