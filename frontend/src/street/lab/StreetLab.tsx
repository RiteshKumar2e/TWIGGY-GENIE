/**
 * DEV-ONLY street lab: the real street engine on a fixed, recorded route with a synthetic tracking
 * timeline, so rider motion, signals, traffic and the camera can be tested in seconds without placing
 * real orders. Same architecture as the tracking page (startStreet + the same tracking contract);
 * only the "server" is simulated here, on a virtual clock with pause / resume / speed / seek.
 *
 * Only reachable when built for development (vite dev) or with VITE_STREET_LAB=1 — see main.tsx.
 *   /?streetlab                          pickup first (30 s), then a distance-based ride (40 km/h, the app's default)
 *   &leg=150                             old fast demo timing (leg seconds; default: distance at 40 km/h)
 *   &start=pickup|ride|mid|arrive|door   where on the timeline to open (mid = opening mid-delivery)
 *   &city=bengaluru|mumbai|delhi|hyderabad|chennai|pune   which recorded route (fixtures/labRoute*.json)
 *   &speed=4                             initial simulation speed
 *   &real=1                              payload says simulated:false (real GPS behaviour)
 *   &streetdebug                         debug hooks (window.__streetEngine, __streetMotionLog, …)
 * Route geometry: OSRM on OpenStreetMap data (© OpenStreetMap contributors, ODbL) — fixtures/labRoute.json.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Tracking } from '../../lib/types';
import { PICKUP_PHASES, PICKUP_SECONDS } from '../../lib/pickup';
import { HANDOVER_PHASES, HANDOVER_SECONDS } from '../../lib/handover';
import { cumulativeKm, distanceAtProgress, timeProfile, type LngLat } from '../../lib/route';
import { startStreet, type MotionSnapshot, type RiderFix, type StreetEngine } from '../engine';
import { RouteOverview } from '../RouteOverview';
import bengaluru from '../fixtures/labRoute.json';
import mumbai from '../fixtures/labRoute-mumbai.json';
import delhi from '../fixtures/labRoute-delhi.json';
import hyderabad from '../fixtures/labRoute-hyderabad.json';
import chennai from '../fixtures/labRoute-chennai.json';
import pune from '../fixtures/labRoute-pune.json';

const q = new URLSearchParams(location.search);
/** `?city=`: the recorded route to ride (OSRM on OpenStreetMap); Bengaluru unless told. */
const FIXTURES = { bengaluru, mumbai, delhi, hyderabad, chennai, pune };
const fixture = FIXTURES[(q.get('city') ?? 'bengaluru').toLowerCase() as keyof typeof FIXTURES] ?? bengaluru;
const ROUTE = fixture.route.coordinates as LngLat[];
const CUM = cumulativeKm(ROUTE);
const PROFILE = timeProfile(ROUTE, CUM);
const TOTAL_KM = CUM.at(-1) ?? 0;
const LEG = Number(q.get('leg')) || Math.round((TOTAL_KM / 40) * 3600); // 40 km/h unless told
const PRE = 4; // s awaiting dispatch before the pickup starts

/** Virtual server clock: real time × speed, pausable and seekable. */
class LabClock {
  private base = Date.now();
  private virt = Date.now();
  speed = Number(q.get('speed')) || 1;
  paused = false;
  now(): number {
    const r = Date.now();
    if (!this.paused) this.virt += (r - this.base) * this.speed;
    this.base = r;
    return this.virt;
  }
  seek(ms: number) {
    this.now();
    this.virt = ms;
  }
}

function timeline(t0: number) {
  const dispatch = t0 + PRE * 1000;
  const rideStart = dispatch + PICKUP_SECONDS * 1000;
  const arrive = rideStart + LEG * 1000;
  const done = arrive + HANDOVER_SECONDS * 1000;
  return { dispatch, rideStart, arrive, done };
}

function tracking(now: number, tl: ReturnType<typeof timeline>): Tracking {
  const iso = (ms: number) => new Date(ms).toISOString();
  let state: Tracking['state'] = 'awaiting_dispatch';
  let progress = 0;
  if (now >= tl.done) state = 'delivered';
  else if (now >= tl.arrive) state = 'at_door';
  else if (now >= tl.rideStart) {
    progress = (now - tl.rideStart) / (tl.arrive - tl.rideStart);
    const km = distanceAtProgress(CUM, PROFILE, progress);
    state = TOTAL_KM - km <= 0.15 ? 'arriving' : 'in_transit';
  } else if (now >= tl.dispatch) state = 'at_restaurant';
  if (state === 'at_door' || state === 'delivered') progress = 1;
  const pkSec = (now - tl.dispatch) / 1000;
  const hoSec = (now - tl.arrive) / 1000;
  const remainingKm = TOTAL_KM - distanceAtProgress(CUM, PROFILE, progress);
  const t: Tracking & { simulated?: boolean; seq?: number } = {
    order_id: 'ord_streetlab',
    status: state === 'delivered' ? 'DELIVERED' : 'OUT_FOR_DELIVERY',
    state,
    mode: 'simulated',
    restaurant: fixture.restaurant,
    destination: fixture.destination,
    route: { source: 'osrm', distance_km: fixture.route.distance_km, coordinates: ROUTE },
    notice: null,
    needs_location: false,
    rider: { lat: 0, lng: 0, bearing: 0, progress },
    remaining_distance_km: remainingKm,
    eta_minutes: Math.max(0, Math.round((tl.arrive - now) / 60000)),
    dispatched_at: now >= tl.dispatch ? iso(tl.dispatch) : null,
    ride_starts_at: now >= tl.dispatch ? iso(tl.rideStart) : null,
    leg_seconds: LEG,
    estimated_arrival_at: iso(tl.arrive),
    delivered_at: state === 'delivered' ? iso(tl.done) : null,
    pickup:
      now >= tl.dispatch
        ? { started_at: iso(tl.dispatch), ends_at: iso(tl.rideStart), seconds: PICKUP_SECONDS, phase: state === 'at_restaurant' ? (PICKUP_PHASES.find((p) => pkSec < p.until)?.phase ?? 'complete') : 'complete' }
        : null,
    handover:
      now >= tl.arrive
        ? { arrived_at: iso(tl.arrive), ends_at: iso(tl.done), seconds: HANDOVER_SECONDS, phase: HANDOVER_PHASES.find((p) => hoSec < p.until)?.phase ?? 'complete' }
        : null,
    computed_at: iso(now),
    simulated: q.get('real') === '1' ? false : true,
    seq: Math.floor(now / 1000),
  };
  return t;
}

function startOffset(tl: ReturnType<typeof timeline>, where: string | null): number {
  switch (where) {
    case 'ride':
      return tl.rideStart - 2000;
    case 'mid':
      return (tl.rideStart + tl.arrive) / 2;
    case 'arrive':
      return tl.arrive - 25000;
    case 'door':
      return tl.arrive - 2000;
    default:
      return tl.dispatch - 2000;
  }
}

function Lab() {
  const box = useRef<HTMLDivElement>(null);
  const clockRef = useRef(new LabClock());
  const tlRef = useRef(timeline(Date.now()));
  const eng = useRef<StreetEngine | null>(null);
  const sink = useRef<((r: RiderFix) => void) | null>(null);
  const register = useCallback((fn: ((r: RiderFix) => void) | null) => {
    sink.current = fn;
  }, []);
  const [status, setStatus] = useState('loading');
  const [info, setInfo] = useState<{ m: MotionSnapshot | null; state: string; speed: number; paused: boolean; vt: number }>({ m: null, state: '', speed: 1, paused: false, vt: 0 });

  useEffect(() => {
    const clock = clockRef.current;
    const tl = tlRef.current;
    clock.seek(startOffset(tl, q.get('start')));
    const el = box.current!;
    const e = startStreet({
      el,
      tracking: () => tracking(clock.now(), tl),
      offsetMs: () => clock.now() - Date.now(),
      customerKind: 'neutral',
      onStatus: (s) => setStatus(s.status + (s.message ? `: ${s.message}` : '')),
      timeScale: () => (clock.paused ? 0 : clock.speed),
      onRider: (r) => sink.current?.(r),
    });
    eng.current = e;
    (window as unknown as { __lab?: unknown }).__lab = {
      engine: e,
      clock,
      tl,
      leg: LEG,
      seek: (ms: number) => clock.seek(ms),
      tracking: () => tracking(clock.now(), tl),
    };
    const id = setInterval(() => {
      const now = clock.now();
      setInfo({ m: e.motion(), state: tracking(now, tl).state, speed: clock.speed, paused: clock.paused, vt: (now - tl.rideStart) / 1000 });
    }, 250);
    return () => {
      clearInterval(id);
      e.dispose();
    };
  }, []);

  const c = clockRef.current;
  const tl = tlRef.current;
  const btn = 'rounded border border-white/30 bg-black/50 px-2 py-1 text-xs text-white hover:bg-black/70';
  const m = info.m;
  return (
    <div className="fixed inset-0 bg-[#cfdbe4]">
      <div ref={box} className="absolute inset-0" />
      {status === 'ready' && <RouteOverview tracking={tracking(c.now(), tl)} register={register} debug={q.has('streetdebug')} />}
      <div className="absolute left-2 top-2 z-10 flex max-w-[95vw] flex-wrap gap-1" id="lab-controls">
        <span className="rounded bg-amber-500 px-2 py-1 text-xs font-semibold text-black">STREET LAB (dev) · simulated</span>
        <button className={btn} onClick={() => (c.paused = !c.paused)}>{info.paused ? 'Resume' : 'Pause'}</button>
        {[0.25, 1, 2, 4, 8].map((s) => (
          <button key={s} className={btn} aria-pressed={info.speed === s} onClick={() => (c.speed = s)}>{s}×</button>
        ))}
        <button className={btn} onClick={() => c.seek(tl.dispatch - 1000)}>Pickup</button>
        <button className={btn} onClick={() => c.seek(tl.rideStart - 1000)}>Ride</button>
        <button className={btn} onClick={() => c.seek((tl.rideStart + tl.arrive) / 2)}>Mid</button>
        <button className={btn} onClick={() => c.seek(tl.arrive - 25000)}>Arrival</button>
        <button className={btn} onClick={() => eng.current?.setCameraMode('follow')}>Follow</button>
        <button className={btn} onClick={() => eng.current?.setCameraMode('free')}>Free</button>
        <button className={btn} onClick={() => eng.current?.recenter()}>Recenter</button>
      </div>
      <pre className="pointer-events-none absolute bottom-2 left-2 z-10 rounded bg-black/60 p-2 text-[11px] leading-tight text-white" id="lab-readout">
        {`${status}\nstate ${info.state} · ride t ${info.vt.toFixed(1)} s · leg ${LEG} s · ${info.paused ? 'PAUSED' : `${info.speed}×`}\n`}
        {m
          ? `v ${(m.v * 3.6).toFixed(1)} km/h · a ${m.a.toFixed(2)} · ${m.state}${m.filtering ? ' (filtering)' : ''}\nℓ ${m.l.toFixed(1)} / ${m.len.toFixed(0)} m · auth ${m.lAuth.toFixed(1)} · server ahead by ${m.lag.toFixed(0)} m\ncamera ${m.camera} · red stops ${m.stats.redStops} · stop ${m.stopReason ?? "none"} · pace ${(m.vPace * 3.6).toFixed(0)} km/h · filters ${m.stats.filters} · resyncs ${m.stats.resyncs}`
          : ''}
      </pre>
      <div className="pointer-events-none absolute bottom-0 right-0 z-10 bg-black/40 px-2 py-0.5 text-[10px] text-white">Route © OpenStreetMap contributors (ODbL) via OSRM · OpenFreeMap · Overture Maps</div>
    </div>
  );
}

export function mountStreetLab(el: HTMLElement): Root {
  const root = createRoot(el);
  root.render(<Lab />);
  return root;
}
