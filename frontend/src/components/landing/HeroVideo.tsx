import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { prefersReducedMotion } from '../../animations/gsap/presets';

type Mode = 'landscape' | 'portrait' | 'still';

const SOURCES = {
  landscape: { webm: '/media/hero-1280.webm', mp4: '/media/hero-1280.mp4', poster: '/media/hero-poster-1280.jpg' },
  portrait: { webm: '/media/hero-portrait-540.webm', mp4: '/media/hero-portrait-540.mp4', poster: '/media/hero-poster-portrait.jpg' },
} as const;

const ALT = 'Two copper bowls of Indian curry and a plate of steamed rice on a sunlit restaurant table';

function pickMode(): Mode {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (prefersReducedMotion() || conn?.saveData) return 'still';
  return window.matchMedia('(max-width: 767px) and (orientation: portrait)').matches ? 'portrait' : 'landscape';
}

/**
 * Full-bleed hero footage. Muted, looped, inline; paused when off-screen or the tab is hidden.
 * The poster is the loop's first frame, so there is no visible jump when playback starts.
 * Reduced motion and Save-Data get the still frame instead, and anyone can pause it.
 */
export function HeroVideo() {
  const [mode, setMode] = useState<Mode>(() => (typeof window === 'undefined' ? 'still' : pickMode()));
  const [paused, setPaused] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const visible = useRef(true);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setMode(pickMode());
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const sync = () => {
      if (paused || !visible.current || document.hidden) v.pause();
      else v.play().catch(() => { /* autoplay refused: the poster stays, which is fine */ });
    };
    const io = new IntersectionObserver(([e]) => { visible.current = e?.isIntersecting ?? true; sync(); }, { threshold: 0.05 });
    io.observe(v);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, [mode, paused]);

  if (mode === 'still') {
    return (
      <div data-hero-media className="absolute inset-0 -z-20">
        <picture>
          <source media="(max-width: 767px) and (orientation: portrait)" srcSet={SOURCES.portrait.poster} />
          <img src={SOURCES.landscape.poster} alt={ALT} fetchPriority="high" className="absolute inset-0 size-full object-cover" />
        </picture>
      </div>
    );
  }
  const s = SOURCES[mode];
  return (
    <>
      <div data-hero-media className="absolute inset-0 -z-20">
      <video
        key={mode}
        ref={video}
        className="absolute inset-0 size-full object-cover"
        poster={s.poster}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        disablePictureInPicture
        aria-label={ALT}
      >
        <source src={s.webm} type="video/webm" />
        <source src={s.mp4} type="video/mp4" />
      </video>
      </div>
      <button
        type="button"
        onClick={() => setPaused((p) => !p)}
        className="absolute bottom-5 right-5 z-20 inline-flex h-9 items-center gap-1.5 rounded-full border border-white/40 bg-ink/45 px-3 text-xs font-medium text-white transition-colors hover:bg-ink/55"
        aria-pressed={paused}
      >
        {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        {paused ? 'Play video' : 'Pause video'}
      </button>
    </>
  );
}
