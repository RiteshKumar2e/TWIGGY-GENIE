import { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, Move, Navigation, Route as RouteIcon } from 'lucide-react';
import type { Tracking } from '../lib/types';
import { startStreet, type CameraMode, type RiderFix, type StreetEngine, type StreetStats } from './engine';
import { RouteOverview } from './RouteOverview';
import { loadStreetData, type StreetSource } from './streetData';
import { webglAvailable } from './StreetBoundary';

interface Props {
  tracking: Tracking;
  customerKind: 'man' | 'woman' | 'neutral';
  /** Back to the route map (the user's choice: kept until they pick the street view again). */
  onClose: () => void;
  /** The 3D view cannot run on this device (no WebGL, or it keeps losing the GPU): stay on the map. */
  onUnavailable?: (reason: string) => void;
  /** The opaque 3D view is (or stops being) on screen: the map underneath can stop drawing. */
  onCoverChange?: (covering: boolean) => void;
  /** Admin view: every control and note. Customers get only Follow rider, Free camera and Recenter. */
  admin?: boolean;
}

type Status = { status: 'loading' | 'ready' | 'error'; message?: string; notice?: string };
/** Camera modes the HTML controls offer ('Route overview' leaves the street view for the map). */
type UiCamera = 'follow' | 'free';
/** The engine's optional camera API (motion agent); older engines only have setMode/recenter. */
type CameraApi = StreetEngine;

/** After this long still loading, the pill offers Retry / Route overview (the load keeps going). */
const SLOW_MS = 25_000;
/** After this long the load is declared failed (the data loader's own deadline is 40 s). */
const GIVE_UP_MS = 65_000;
/** Background re-downloads of missing street data before the scene settles for what it has. */
const RECHECKS = 5;
/** More context losses than this within LOSS_WINDOW_MS: the GPU is not coping, stay on the map. */
const MAX_LOSSES = 3;
const LOSS_WINDOW_MS = 60_000;

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function applyCamera(e: CameraApi, m: UiCamera) {
  if (e.setCameraMode) e.setCameraMode(m);
  else e.setMode(m as CameraMode);
}

/**
 * Street-level "follow the rider" view: the delivery seen from behind the scooter, through the real
 * streets of the route (OpenStreetMap roads, Overture buildings) with simulated traffic and people.
 * Loaded on demand; uses no paid service and no API key.
 *
 * Readiness is explicit and always settles: loading (with the current step), ready, or an error with
 * Retry while the route map underneath stays live. Never an endless spinner: past SLOW_MS the pill
 * offers Retry / Route overview, past GIVE_UP_MS it becomes an error.
 */
export function StreetScene({ tracking, customerKind, onClose, onUnavailable, onCoverChange, admin = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(tracking);
  live.current = tracking;
  const offset = useRef(0);
  const engine = useRef<CameraApi | null>(null);
  const [status, setStatus] = useState<Status>({ status: 'loading' });
  const statusRef = useRef(status);
  statusRef.current = status;
  const [mode, setMode] = useState<UiCamera>('follow');
  const modeRef = useRef<UiCamera>(mode);
  modeRef.current = mode;
  const [stats, setStats] = useState<StreetStats | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  const [source, setSource] = useState<{ source: StreetSource; attribution?: string } | null>(null);
  const losses = useRef<number[]>([]);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;
  const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('streetdebug');
  // The route overview's update function: the engine hands it the displayed rider (no React state per frame).
  const riderSink = useRef<((r: RiderFix) => void) | null>(null);
  const registerOverview = useCallback((fn: ((r: RiderFix) => void) | null) => {
    riderSink.current = fn;
  }, []);

  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);

  useEffect(() => {
    const el = box.current;
    setStatus({ status: 'loading' });
    setSlow(false);
    setSource(null);
    const route = live.current.route?.coordinates as Array<[number, number]> | undefined;
    if (!el || !route || route.length < 2) {
      setStatus({ status: 'error', message: 'The road route is not available yet, so there is no street to show.' });
      return;
    }
    // Feature-detect before creating any renderer: without WebGL2 the route map is the view.
    if (!webglAvailable()) {
      setStatus({ status: 'error', message: '3D street view is not supported on this device.' });
      unavailable.current?.('webgl');
      return;
    }
    let alive = true;
    // Which data the street is built from (live services or the cached demo street): shared download.
    const data = loadStreetData(route);
    data.promise.then((d) => alive && setSource({ source: d.source ?? 'live', attribution: d.attribution }), () => {});

    let e: CameraApi;
    try {
      e = startStreet({
        el,
        tracking: () => live.current,
        offsetMs: () => offset.current,
        customerKind,
        onStatus: (s) => alive && setStatus(s),
        onStats: debug ? setStats : undefined,
        onRider: (r) => riderSink.current?.(r),
      });
    } catch (err) {
      console.error('Street view could not start:', err);
      data.unlisten();
      setStatus({ status: 'error', message: 'The 3D street view could not start on this device.' });
      return;
    }
    engine.current = e;
    // Keep the chosen camera across rebuilds (retry, context restore).
    applyCamera(e, modeRef.current);

    // GPU context loss (driver reset, too many contexts, memory pressure): pause with a note, then
    // rebuild on restore (or after a short wait). Repeated losses turn 3D off for this visit.
    const canvas = el.querySelector('canvas');
    const gl = canvas?.getContext('webgl2') ?? null;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    const rebuild = () => {
      clearTimeout(restoreTimer);
      if (alive) setAttempt((a) => a + 1);
    };
    const onLost = (ev: Event) => {
      ev.preventDefault(); // lets the browser restore it
      const now = Date.now();
      losses.current = [...losses.current.filter((t) => now - t < LOSS_WINDOW_MS), now];
      if (losses.current.length > MAX_LOSSES) {
        setStatus({ status: 'error', message: 'The 3D view keeps losing the graphics processor, so it is turned off for now.' });
        unavailable.current?.('context-lost');
        return;
      }
      setStatus({ status: 'loading', message: 'The 3D view was interrupted. Restoring…' });
      restoreTimer = setTimeout(rebuild, 3000);
    };
    canvas?.addEventListener('webglcontextlost', onLost);
    canvas?.addEventListener('webglcontextrestored', rebuild);

    return () => {
      alive = false;
      clearTimeout(restoreTimer);
      canvas?.removeEventListener('webglcontextlost', onLost);
      canvas?.removeEventListener('webglcontextrestored', rebuild);
      data.unlisten();
      engine.current = null;
      try {
        e.dispose();
      } catch (err) {
        console.warn('Street view dispose failed:', err);
      }
      // Hand the GPU context back now instead of waiting for garbage collection: repeated
      // navigation must not pile up WebGL contexts (browsers cap them at ~16).
      try {
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        /* already lost */
      }
    };
    // The scene is built once per open (and per retry); live tracking updates are read through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // No endless spinner: offer a way out when slow, give up when far too slow.
  useEffect(() => {
    if (status.status !== 'loading') return;
    const a = setTimeout(() => setSlow(true), SLOW_MS);
    const b = setTimeout(() => {
      if (statusRef.current.status === 'loading') setStatus({ status: 'error', message: 'The 3D street view is taking too long to load.' });
    }, GIVE_UP_MS);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [status.status, attempt]);

  // Back online after a failure (or a street drawn without map data): try again on its own.
  useEffect(() => {
    const onOnline = () => {
      const s = statusRef.current;
      if (s.status === 'error' || (s.status === 'ready' && s.notice && /could not be loaded/.test(s.notice))) setAttempt((a) => a + 1);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  // Drawn without (some of) its map data, e.g. a network blip at load time that never fired
  // 'online': keep fetching the data quietly in the background (30 s, then 60 s, up to 120 s apart)
  // and rebuild the scene only once it has arrived, so a working scene is never torn down for nothing.
  // At most RECHECKS tries per scene (a place may simply have no mapped buildings).
  const thin = status.status === 'ready' && Boolean(status.notice && /could not be loaded/.test(status.notice));
  useEffect(() => {
    if (!thin) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    let release = () => {};
    let tries = 0;
    const tryAgain = (wait: number) => {
      if (++tries > RECHECKS) return;
      timer = setTimeout(() => {
        const route = live.current.route?.coordinates as Array<[number, number]> | undefined;
        if (stop || !route || route.length < 2) return;
        const job = loadStreetData(route);
        release = job.unlisten;
        void job.promise.then((d) => {
          release();
          if (stop) return;
          if (d.roads.length > 0 && d.buildings.length > 0) setAttempt((a) => a + 1);
          else tryAgain(Math.min(wait * 2, 120_000));
        });
      }, wait);
    };
    tryAgain(30_000);
    return () => {
      stop = true;
      clearTimeout(timer);
      release();
    };
  }, [thin, attempt]);

  const pick = (m: UiCamera) => {
    setMode(m);
    if (engine.current) applyCamera(engine.current, m);
  };
  const recenter = () => {
    setMode('follow');
    const e = engine.current;
    if (!e) return;
    e.recenter();
    e.setCameraMode?.('follow');
  };

  const ready = status.status === 'ready';
  const cover = useRef(onCoverChange);
  cover.current = onCoverChange;
  useEffect(() => {
    cover.current?.(ready);
    return () => cover.current?.(false);
  }, [ready]);
  const notice = status.notice ?? (source?.source === 'demo' ? 'Live map data is unavailable: showing the cached demo street (open map data saved earlier).' : undefined);
  const btn = 'inline-flex min-h-9 items-center justify-center gap-1.5 px-2.5 text-xs font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11';

  return (
    // Until the scene is ready the route map underneath stays in view (and usable): only a small
    // progress pill sits on top. The 3D view fades in when it has something to show.
    <div className={`absolute inset-0 z-20 ${ready ? '' : 'pointer-events-none'}`} role="region" aria-label="Street-level view" aria-busy={status.status === 'loading'}>
      <div ref={box} className={`absolute inset-0 bg-[#cfdbe4] ${reducedMotion() ? '' : 'transition-opacity duration-700'} ${ready ? 'opacity-100' : 'opacity-0'}`} />
      {status.status === 'loading' && (
        <div className="absolute inset-x-0 top-14 flex justify-center px-3" role="status" aria-live="polite">
          <span className="pointer-events-auto inline-flex max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl bg-surface/95 px-3 py-1.5 text-xs text-ink-soft shadow ring-1 ring-line">
            <span className="size-2 shrink-0 animate-pulse rounded-full bg-brand motion-reduce:animate-none" aria-hidden="true" />
            <span>{status.message ?? 'Preparing the 3D street view…'}</span>
            {slow && (
              <>
                <span className="text-muted">Still working; the route map stays live.</span>
                <button type="button" onClick={() => setAttempt((a) => a + 1)} className="rounded-md border border-line px-2 py-0.5 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11">Retry</button>
                {admin && <button type="button" onClick={onClose} className="rounded-md border border-line px-2 py-0.5 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11">Route overview</button>}
              </>
            )}
          </span>
        </div>
      )}
      {status.status === 'error' && (
        <div className="pointer-events-auto absolute inset-x-3 top-14 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-lg border border-danger/25 bg-surface p-3 text-xs text-danger shadow" role="alert">
          <span className="min-w-40 flex-1">{status.message} The route map below stays live.</span>
          <button type="button" onClick={() => setAttempt((a) => a + 1)} className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11">Retry</button>
          {admin && <button type="button" onClick={onClose} className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11">Route overview</button>}
        </div>
      )}
      {/* Camera controls, top right (the status chip sits top left; the rider is in the lower middle). */}
      <div className={`pointer-events-auto absolute right-2 top-2 flex items-center gap-1.5 ${ready ? '' : 'hidden'}`} role="toolbar" aria-label="Street view camera">
        {admin && (
          <button type="button" onClick={onClose} className={`${btn} rounded-md border border-line bg-surface/95 text-ink shadow-sm hover:bg-subtle`} title="Route overview">
            <RouteIcon className="size-3.5" aria-hidden="true" /><span className="max-sm:sr-only">Route overview</span>
          </button>
        )}
        <div className="inline-flex overflow-hidden rounded-md border border-line bg-surface/95 shadow-sm" role="group" aria-label="Camera mode">
          <button type="button" aria-pressed={mode === 'follow'} onClick={() => pick('follow')} className={`${btn} ${mode === 'follow' ? 'bg-ink text-surface' : 'text-ink hover:bg-subtle'}`} title="Follow rider">
            <Navigation className="size-3.5" aria-hidden="true" /><span className="max-sm:sr-only">Follow rider</span>
          </button>
          <button type="button" aria-pressed={mode === 'free'} onClick={() => pick('free')} className={`${btn} ${mode === 'free' ? 'bg-ink text-surface' : 'text-ink hover:bg-subtle'}`} title="Free camera: drag to look around">
            <Move className="size-3.5" aria-hidden="true" /><span className="max-sm:sr-only">Free camera</span>
          </button>
        </div>
        <button type="button" onClick={recenter} className={`${btn} rounded-md border border-line bg-surface/95 text-ink shadow-sm hover:bg-subtle`} title="Recenter on the rider">
          <Crosshair className="size-3.5" aria-hidden="true" /><span className="max-sm:sr-only">Recenter</span>
        </button>
      </div>
      {admin && ready && notice && <div className="absolute inset-x-2 top-14 mx-auto w-fit max-w-sm rounded-md bg-surface/95 px-2 py-1 text-center text-[11px] text-ink-soft shadow-sm" role="note">{notice}</div>}
      {debug && stats && (
        <pre className="pointer-events-none absolute right-2 top-14 rounded bg-black/60 p-2 text-[10px] leading-tight text-white">
          {`${stats.fps} fps · ${stats.drawCalls} draws · ${(stats.triangles / 1000).toFixed(0)}k tris\nload ${stats.loadMs ?? '…'} ms · geo ${stats.geometries} · tex ${stats.textures}\nroads ${stats.roads} · bldg ${stats.buildings} · junc ${stats.junctions} · signals ${stats.signals}\ncars ${stats.vehiclesVisible} · people ${stats.pedestriansVisible} · ${stats.phase}
${stats.rider}${stats.missing.length ? `\nmissing: ${stats.missing.join(', ')}` : ''}\ndata ${source?.source ?? '…'} · try ${attempt}`}
        </pre>
      )}
      {admin && ready && <RouteOverview tracking={tracking} register={registerOverview} debug={debug} />}
      {admin && ready && <details className="absolute bottom-6 left-2 text-[11px]">
        <summary className="inline-flex min-h-7 cursor-pointer list-none items-center rounded-md bg-surface/90 px-2 py-1 text-ink-soft shadow-sm pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">What's real here?</summary>
        <div className="absolute bottom-full left-0 mb-1 w-72 max-w-[calc(100vw-2rem)] space-y-1 rounded-md bg-surface/95 p-2.5 text-ink-soft shadow">
          <p><span className="font-medium text-ink">Real:</span> the road route, street layout and road classes (OpenStreetMap), building outlines and heights (Overture Maps), mapped shops.</p>
          <p><span className="font-medium text-ink">Simulated:</span> the rider's timing, traffic, pedestrians, signal timings and positions, façades, shop signs, trees and street furniture.</p>
          {source?.source === 'demo' && <p><span className="font-medium text-ink">Cached:</span> the live map services did not answer, so this street comes from a saved copy of the same open data for the demo route.</p>}
        </div>
      </details>}
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 ${ready ? '' : 'hidden'} bg-gradient-to-t from-black/40 to-transparent px-2 pb-1 pt-5 text-right text-[10px] leading-tight text-white`}>
        © OpenStreetMap contributors (ODbL) · OpenFreeMap · Overture Maps{source?.source === 'demo' ? ' · cached demo data' : ''} · 3D assets: Poly Haven, Kenney, Quaternius (CC0), Microsoft Rocketbox (MIT)
      </div>
    </div>
  );
}
