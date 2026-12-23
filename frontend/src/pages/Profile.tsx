import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, LocateFixed, LogOut } from 'lucide-react';
import { api, API_URL, errorMessage } from '../lib/api';
import { qk, useProfile } from '../lib/queries';
import { useAuth } from '../store/auth';
import type { Diet, Insights, Profile } from '../lib/types';
import { ALL_ALLERGENS, allergenLabel, CITIES, DIET_LABEL, inr } from '../lib/format';
import { Button, ErrorNote, Field, Spinner } from '../components/ui';
import { AvatarPreferenceCard } from '../components/AvatarPreference';

export function ProfilePage() {
  const profile = useProfile();
  const insights = useQuery({ queryKey: qk.insights, queryFn: () => api<Insights>('/api/preferences/insights') });
  const qc = useQueryClient();
  const nav = useNavigate();
  const { token, setToken } = useAuth();
  const [form, setForm] = useState<{ name: string; city: string; address: string; diet: Diet; allergens: string[]; budget: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (profile.data && !form) {
      const p = profile.data;
      setForm({ name: p.name ?? '', city: p.city ?? 'Bengaluru', address: p.delivery_address ?? '', diet: p.diet, allergens: p.allergens, budget: p.budget?.toString() ?? '' });
    }
  }, [profile.data, form]);

  const save = useMutation({
    mutationFn: (f: NonNullable<typeof form>) =>
      api<Profile>('/api/me', { method: 'PATCH', json: { name: f.name || null, city: f.city, delivery_address: f.address || null, diet: f.diet, allergens: f.allergens, budget: f.budget ? Number(f.budget) : null } }),
    onSuccess: (p) => {
      qc.setQueryData(qk.profile, p);
      void qc.invalidateQueries({ queryKey: qk.cart });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });
  // Saves the browser's current position as the delivery pin. The server checks it is inside the chosen city.
  const [locError, setLocError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const savePin = useMutation({
    mutationFn: (c: { lat: number; lng: number; city: string }) =>
      api<Profile>('/api/me', { method: 'PATCH', json: { city: c.city, delivery_lat: c.lat, delivery_lng: c.lng } }),
    onSuccess: (p) => { qc.setQueryData(qk.profile, p); setLocError(null); },
    onError: (e) => setLocError(errorMessage(e)),
  });
  const locateMe = (city: string) => {
    setLocError(null);
    if (!('geolocation' in navigator)) { setLocError('This browser cannot share its location.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        savePin.mutate({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)), city });
      },
      (err) => {
        setLocating(false);
        setLocError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied. Allow it in your browser settings to use this.' : 'Could not get your location. Try again in a moment.');
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  };
  const pin = profile.data?.delivery_lat != null && profile.data?.delivery_lng != null ? { lat: profile.data.delivery_lat, lng: profile.data.delivery_lng } : null;

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setToken(null);
    qc.clear();
    nav('/', { replace: true });
  };

  if (!form) return <Spinner />;
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm({ ...form, [k]: v });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(form); };

  return (
    <div className="mx-auto grid max-w-5xl gap-8 px-4 py-8 md:grid-cols-[1.4fr_1fr] md:px-6">
      <div>
        <p className="eyebrow">Profile</p>
        <h1 className="mb-6 text-2xl text-ink">Preferences</h1>
        <form onSubmit={submit} className="card space-y-5 p-5 md:p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name"><input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="City"><select className="input" value={form.city} onChange={(e) => set('city', e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          </div>
          <Field label="Delivery address" hint="Delivery estimates use your city's centre unless precise coordinates are saved."><input className="input" value={form.address} onChange={(e) => set('address', e.target.value)} /></Field>
          <div className="rounded-lg border border-line bg-subtle/50 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-ink">Delivery pin</div>
                <div className="text-xs text-muted">{pin ? `Saved: ${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}. Used for the live tracking map.` : 'Not set. Save it to see your order on the map.'}</div>
              </div>
              <Button type="button" size="sm" variant="secondary" loading={locating || savePin.isPending} onClick={() => locateMe(form.city)}>
                <LocateFixed className="size-4" />Use my current location
              </Button>
            </div>
            {locError && <div className="mt-2"><ErrorNote>{locError}</ErrorNote></div>}
          </div>
          <Field label="Diet" hint="Jain excludes onion, garlic and root vegetables; it is stricter than vegetarian.">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(Object.keys(DIET_LABEL) as Diet[]).map((d) => (
                <button type="button" key={d} onClick={() => set('diet', d)} className={`rounded-lg border px-3 py-2 text-sm ${form.diet === d ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-soft hover:bg-subtle'}`}>{DIET_LABEL[d]}</button>
              ))}
            </div>
          </Field>
          <Field label="Allergies" hint="Dishes with these allergens, or with missing allergen data, are never added to your cart.">
            <div className="flex flex-wrap gap-1.5">
              {ALL_ALLERGENS.map((a) => {
                const on = form.allergens.includes(a);
                return <button type="button" key={a} aria-pressed={on} onClick={() => set('allergens', on ? form.allergens.filter((x) => x !== a) : [...form.allergens, a])} className={`rounded-full border px-3 py-1 text-xs ${on ? 'border-danger bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft hover:bg-subtle'}`}>{allergenLabel(a)}</button>;
              })}
            </div>
          </Field>
          <Field label="Default budget per order (₹)" hint="Leave empty for no limit."><input className="input sm:w-48" type="number" min={1} value={form.budget} onChange={(e) => set('budget', e.target.value)} /></Field>
          {save.error && <ErrorNote>{errorMessage(save.error)}</ErrorNote>}
          <div className="flex items-center gap-3">
            <Button type="submit" loading={save.isPending}>Save preferences</Button>
            {saved && <span className="text-sm text-success">Saved</span>}
          </div>
        </form>
      </div>

      <aside className="space-y-6 md:pt-[5.25rem]">
        <AvatarPreferenceCard />
        <div className="card space-y-3 p-5">
          <h2 className="text-xl text-ink">Your favourites</h2>
          {insights.isLoading ? <Spinner /> : insights.data?.order_count ? (
            <>
              <p className="text-sm text-muted">From {insights.data.order_count} order{insights.data.order_count > 1 ? 's' : ''} · average {inr(insights.data.average_order_value)}. Genie uses these as gentle suggestions, never over your restrictions.</p>
              <ul className="space-y-1.5 text-sm">
                {insights.data.favourite_dishes.map((d) => <li key={d.dish_id} className="flex justify-between gap-2"><span className="text-ink">{d.name} <span className="text-muted">· {d.restaurant_name}</span></span><span className="text-muted">×{d.times_ordered}</span></li>)}
              </ul>
              <p className="text-xs text-muted">Top cuisines: {insights.data.favourite_cuisines.map((c) => c.cuisine).join(', ')}</p>
            </>
          ) : <p className="text-sm text-muted">Order a few times and Genie will remember what you like.</p>}
        </div>
        <div className="card space-y-3 p-5">
          <h2 className="text-xl text-ink">Use Twiggy in your AI assistant</h2>
          <p className="text-sm text-muted">Point any MCP client at <code className="rounded bg-subtle px-1 font-mono text-xs">{API_URL}/mcp</code> with your token as a bearer header. Treat it like a password.</p>
          <Button variant="secondary" size="sm" onClick={() => { void navigator.clipboard.writeText(token ?? ''); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
            <Copy className="size-3.5" />{copied ? 'Copied' : 'Copy my access token'}
          </Button>
        </div>
        <Button variant="ghost" onClick={() => void logout()}><LogOut className="size-4" />Log out of all devices</Button>
      </aside>
    </div>
  );
}
