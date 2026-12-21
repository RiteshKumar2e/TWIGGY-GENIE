import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../store/auth';
import { Logo } from '../components/Layout';
import { Button, ErrorNote, Field } from '../components/ui';
import { ALL_ALLERGENS, allergenLabel, CITIES, DIET_LABEL } from '../lib/format';
import type { Diet, Profile } from '../lib/types';

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-start justify-center bg-surface px-4 py-12 md:items-center">
      <div className="w-full max-w-md space-y-6">
        <Link to="/welcome" className="flex justify-center" aria-label="Twiggy Genie home"><Logo height={34} /></Link>
        <div className="card space-y-5 p-6 md:p-8">
          <div>
            <h1 className="text-xl text-ink">{title}</h1>
            <p className="mt-1 text-sm text-muted">{subtitle}</p>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

function useFinish() {
  const setToken = useAuth((s) => s.setToken);
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  return (token: string, profile: Profile) => {
    qc.clear();
    setToken(token);
    qc.setQueryData(['profile'], profile);
    nav(loc.state?.from ?? '/genie', { replace: true });
  };
}

export function Login() {
  const finish = useFinish();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/login', { method: 'POST', json: { email, password } });
      finish(r.token, r.profile);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Welcome back" subtitle="Log in to continue ordering with Genie.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email"><input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" loading={busy} className="w-full" size="lg">Log in</Button>
      </form>
      <p className="text-center text-sm text-muted">New to Twiggy? <Link className="font-medium text-brand hover:underline" to="/signup">Create an account</Link></p>
    </Shell>
  );
}

export function Signup() {
  const finish = useFinish();
  const [form, setForm] = useState({ name: '', email: '', password: '', city: 'Bengaluru', diet: 'veg' as Diet, allergens: [] as string[], budget: '', address: '', website: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/signup', {
        method: 'POST',
        json: {
          email: form.email, password: form.password, name: form.name || undefined, city: form.city, diet: form.diet,
          allergens: form.allergens, budget: form.budget ? Number(form.budget) : undefined, delivery_address: form.address || undefined,
          website: form.website || undefined,
        },
      });
      finish(r.token, r.profile);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Create your account" subtitle="Your diet and allergies protect every order, wherever you place it.">
      <form onSubmit={submit} className="relative space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Name"><input className="input" autoComplete="name" value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="City">
            <select className="input" value={form.city} onChange={(e) => set('city', e.target.value)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
          </Field>
        </div>
        <Field label="Email"><input className="input" type="email" autoComplete="email" required value={form.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Password" hint="At least 8 characters."><input className="input" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={(e) => set('password', e.target.value)} /></Field>
        <Field label="Diet">
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(DIET_LABEL) as Diet[]).map((d) => (
              <button type="button" key={d} onClick={() => set('diet', d)} className={`rounded-lg border px-3 py-2 text-sm ${form.diet === d ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-soft hover:bg-subtle'}`}>{DIET_LABEL[d]}</button>
            ))}
          </div>
        </Field>
        <Field label="Allergies">
          <div className="flex flex-wrap gap-1.5">
            {ALL_ALLERGENS.map((a) => {
              const on = form.allergens.includes(a);
              return (
                <button type="button" key={a} aria-pressed={on} onClick={() => set('allergens', on ? form.allergens.filter((x) => x !== a) : [...form.allergens, a])} className={`rounded-full border px-3 py-1 text-xs ${on ? 'border-danger bg-danger-soft text-danger' : 'border-line bg-surface text-ink-soft hover:bg-subtle'}`}>{allergenLabel(a)}</button>
              );
            })}
          </div>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Budget per order (₹)" hint="Optional"><input className="input" type="number" min={1} inputMode="numeric" value={form.budget} onChange={(e) => set('budget', e.target.value)} /></Field>
          <Field label="Delivery address" hint="Optional"><input className="input" autoComplete="street-address" value={form.address} onChange={(e) => set('address', e.target.value)} /></Field>
        </div>
        {/* Honeypot: off-screen and skipped by keyboard and screen readers. Bots that fill every field get rejected. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
          <label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set('website', e.target.value)} /></label>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" loading={busy} className="w-full" size="lg">Create account</Button>
        <p className="text-center text-xs text-muted">By creating an account you agree to the <Link className="underline underline-offset-2 hover:text-ink" to="/terms">terms of use</Link> and <Link className="underline underline-offset-2 hover:text-ink" to="/privacy">privacy policy</Link>.</p>
      </form>
      <p className="text-center text-sm text-muted">Already have an account? <Link className="font-medium text-brand hover:underline" to="/login">Log in</Link></p>
    </Shell>
  );
}
