import { useEffect, useRef, useState } from 'react';
import type { Tracking } from '../lib/types';
import { startStreet, type CameraMode, type StreetEngine, type StreetStats } from './engine';

interface Props {
  tracking: Tracking;
  customerKind: 'man' | 'woman' | 'neutral';
  onClose: () => void;
}

/**
 * Street-level "follow the rider" view: the delivery seen from behind the scooter, through the real
 * streets of the route (OpenStreetMap roads, Overture buildings) with simulated traffic and people.
 * Loaded on demand; uses no paid service and no API key.
 */
export function StreetScene({ tracking, customerKind, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(tracking);
  live.current = tracking;
  const offset = useRef(0);
  const engine = useRef<StreetEngine | null>(null);
  const [status, setStatus] = useState<{ status: 'loading' | 'ready' | 'error'; message?: string; notice?: string }>({ status: 'loading' });
  const [mode, setMode] = useState<CameraMode>('follow');
  const [stats, setStats] = useState<StreetStats | null>(null);
  const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('streetdebug');

  useEffect(() => {
    const server = Date.parse(tracking.computed_at);
    if (Number.isFinite(server)) offset.current = server - Date.now();
  }, [tracking.computed_at]);

  useEffect(() => {
    const el = box.current;
    if (!el || !live.current.route || live.current.route.coordinates.length < 2) {
      setStatus({ status: 'error', message: 'The road route is not available yet, so there is no street to show.' });
      return;
    }
    const e = startStreet({
      el,
      tracking: () => live.current,
      offsetMs: () => offset.current,
      customerKind,
      onStatus: setStatus,
      onStats: debug ? setStats : undefined,
    });
    engine.current = e;
    return () => {
      engine.current = null;
      e.dispose();
    };
    // The scene is built once per open; live tracking updates are read through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (m: CameraMode) => {
    setMode(m);
    engine.current?.setMode(m);
  };

  return (
    <div className="absolute inset-0 z-20 bg-[#cfdbe4]" role="region" aria-label="Street-level view">
      <div ref={box} className="absolute inset-0" />
      {status.status === 'loading' && <div className="pointer-events-none absolute inset-x-0 top-1/2 text-center text-sm text-ink-soft">Loading the streets along your route…</div>}
      {status.status === 'error' && (
        <div className="absolute inset-x-4 top-1/3 mx-auto max-w-md rounded-lg border border-danger/25 bg-surface p-4 text-sm text-danger" role="alert">
          {status.message}
        </div>
      )}
      <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={onClose} className="rounded-md border border-line bg-surface/95 px-3 py-1.5 text-xs font-medium text-ink shadow-sm hover:bg-subtle">
          Route overview
        </button>
        <div className="inline-flex overflow-hidden rounded-md border border-line bg-surface/95 text-xs shadow-sm" role="group" aria-label="Camera">
          <button type="button" aria-pressed={mode === 'follow'} onClick={() => pick('follow')} className={`px-2.5 py-1.5 ${mode === 'follow' ? 'bg-ink text-surface' : 'text-ink hover:bg-subtle'}`}>
            Follow rider
          </button>
          <button type="button" aria-pressed={mode === 'free'} onClick={() => pick('free')} className={`px-2.5 py-1.5 ${mode === 'free' ? 'bg-ink text-surface' : 'text-ink hover:bg-subtle'}`}>
            Free camera
          </button>
        </div>
        <button type="button" onClick={() => { engine.current?.recenter(); setMode('follow'); }} className="rounded-md border border-line bg-surface/95 px-2.5 py-1.5 text-xs text-ink shadow-sm hover:bg-subtle">
          Recenter
        </button>
      </div>
      {status.notice && <div className="absolute right-2 top-2 max-w-xs rounded-md bg-surface/95 px-2 py-1 text-[11px] text-ink-soft shadow-sm">{status.notice}</div>}
      {debug && stats && (
        <pre className="pointer-events-none absolute right-2 top-12 rounded bg-black/60 p-2 text-[10px] leading-tight text-white">
          {`${stats.fps} fps · ${stats.drawCalls} draws · ${(stats.triangles / 1000).toFixed(0)}k tris\nload ${stats.loadMs ?? '…'} ms · geo ${stats.geometries} · tex ${stats.textures}\nroads ${stats.roads} · bldg ${stats.buildings} · junc ${stats.junctions} · signals ${stats.signals}\ncars ${stats.vehiclesVisible} · people ${stats.pedestriansVisible} · ${stats.phase}${stats.missing.length ? `\nmissing: ${stats.missing.join(', ')}` : ''}`}
        </pre>
      )}
      <details className="absolute bottom-8 left-2 text-[11px]">
        <summary className="inline-flex cursor-pointer list-none rounded-md bg-surface/90 px-2 py-1 text-ink-soft shadow-sm [&::-webkit-details-marker]:hidden">What's real here?</summary>
        <div className="mt-1 w-72 space-y-1 rounded-md bg-surface/95 p-2.5 text-ink-soft shadow">
          <p><span className="font-medium text-ink">Real:</span> the road route, street layout and road classes (OpenStreetMap), building outlines and heights (Overture Maps), mapped shops.</p>
          <p><span className="font-medium text-ink">Simulated:</span> the rider's timing, traffic, pedestrians, signal timings and positions, façades, shop signs, trees and street furniture.</p>
        </div>
      </details>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/40 to-transparent px-2 pb-1 pt-5 text-right text-[10px] text-white">
        © OpenStreetMap contributors · OpenFreeMap · Overture Maps · 3D assets: Poly Haven, Kenney, Quaternius (CC0), Microsoft Rocketbox (MIT)
      </div>
    </div>
  );
}
