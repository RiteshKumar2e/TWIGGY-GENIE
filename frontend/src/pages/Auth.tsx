import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../store/auth';
import { Logo } from '../brand/Logo';
import { PasswordInput } from '../components/PasswordInput';
import { Button, ErrorNote, Field } from '../components/ui';
import { ALL_ALLERGENS, allergenLabel, CITIES, DIET_LABEL } from '../lib/format';
import type { Diet, Profile } from '../lib/types';

function AuthShell({
  title,
  subtitle,
  step,
  totalSteps,
  stepLabel,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  step?: number;
  totalSteps?: number;
  stepLabel?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="auth-grid-bg flex min-h-dvh flex-col">
      {/* Top-left brand logo */}
      <header className="w-full px-6 pt-6 sm:px-8 sm:pt-7">
        <Link to="/" aria-label="Twiggy Genie home" className="inline-flex items-center">
          <Logo height={30} />
        </Link>
      </header>

      {/* Centered auth container */}
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-10 sm:px-6 sm:py-12">
        <div className="w-full max-w-[440px] rounded-lg border border-line bg-surface p-7 shadow-[0_1px_2px_rgb(38_52_43/0.03)] sm:p-8">
          {step != null && totalSteps != null && (
            <div className="mb-6">
              <div className="flex items-center justify-between text-xs text-muted">
                <span className="font-medium text-ink-soft">
                  Step {step} of {totalSteps}
                  {stepLabel ? ` · ${stepLabel}` : ''}
                </span>
                <span className="tabular-nums">{Math.round((step / totalSteps) * 100)}%</span>
              </div>
              <div
                className="mt-2 h-1 w-full overflow-hidden rounded-full bg-subtle"
                role="progressbar"
                aria-valuenow={step}
                aria-valuemin={1}
                aria-valuemax={totalSteps}
              >
                <div
                  className="h-full rounded-full bg-brand transition-[width] duration-300 ease-out"
                  style={{ width: `${(step / totalSteps) * 100}%` }}
                />
              </div>
            </div>
          )}

          <div className="mb-6">
            <h1 className="text-[1.45rem] font-semibold tracking-[-0.015em] text-ink">
              {title}
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">{subtitle}</p>
          </div>

          {children}
        </div>

        <div className="mt-6 w-full max-w-[440px] space-y-2 text-center text-xs text-muted">
          {footer}
          <p>© {new Date().getFullYear()} Twiggy Genie</p>
        </div>
      </main>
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
    if (!email.trim() || !password) {
      setError('Please enter your email address and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/login', {
        method: 'POST',
        json: { email: email.trim(), password },
      });
      finish(r.token, r.profile);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to discover and order food your way."
      footer={
        <p className="text-sm text-muted">
          New to Twiggy Genie?{' '}
          <Link
            to="/register"
            className="font-medium text-brand underline-offset-2 hover:text-brand-deep hover:underline"
          >
            Create an account
          </Link>
        </p>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Email address">
          <input
            className="input h-10"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
          />
        </Field>

        <Field label="Password">
          <PasswordInput
            className="h-10"
            autoComplete="current-password"
            placeholder="Enter your password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
          />
        </Field>

        {error && <ErrorNote>{error}</ErrorNote>}

        <Button type="submit" loading={busy} className="mt-1 h-10 w-full">
          Sign in
        </Button>
      </form>
    </AuthShell>
  );
}

export function Signup() {
  const finish = useFinish();
  const [step, setStep] = useState<1 | 2>(1);
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    city: 'Bengaluru',
    diet: 'veg' as Diet,
    allergens: [] as string[],
    budget: '',
    address: '',
    website: '',
  });
  const [stepError, setStepError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (stepError) setStepError(null);
    if (error) setError(null);
  };

  const passwordTooShort = form.password.length > 0 && form.password.length < 8;
  const passwordsMismatch =
    form.confirmPassword.length > 0 && form.password !== form.confirmPassword;

  const handleNext = (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setStepError('Please enter your full name.');
      return;
    }
    if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      setStepError('Please enter a valid email address.');
      return;
    }
    if (form.password.length < 8) {
      setStepError('Password must be at least 8 characters long.');
      return;
    }
    if (form.password !== form.confirmPassword) {
      setStepError('Passwords do not match.');
      return;
    }
    setStepError(null);
    setStep(2);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/signup', {
        method: 'POST',
        json: {
          email: form.email.trim(),
          password: form.password,
          name: form.name.trim() || undefined,
          city: form.city,
          diet: form.diet,
          allergens: form.allergens,
          budget: form.budget ? Number(form.budget) : undefined,
          delivery_address: form.address.trim() || undefined,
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
    <AuthShell
      title="Create your account"
      subtitle={
        step === 1
          ? 'Enter your details to start discovering and ordering food.'
          : 'Set your city, diet and allergies so menus are filtered for you.'
      }
      step={step}
      totalSteps={2}
      stepLabel={step === 1 ? 'Account details' : 'Preferences'}
      footer={
        <p className="text-sm text-muted">
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-medium text-brand underline-offset-2 hover:text-brand-deep hover:underline"
          >
            Sign in
          </Link>
        </p>
      }
    >
      {step === 1 ? (
        <form onSubmit={handleNext} className="space-y-4" noValidate>
          <Field label="Full name *">
            <input
              className="input h-10"
              autoComplete="name"
              placeholder="Your full name"
              required
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
            />
          </Field>

          <Field label="Email address *">
            <input
              className="input h-10"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
              value={form.email}
              onChange={(e) => set('email', e.target.value)}
            />
          </Field>

          <Field
            label="Password *"
            hint="Use at least 8 characters."
          >
            <PasswordInput
              className="h-10"
              autoComplete="new-password"
              placeholder="Create a password"
              required
              minLength={8}
              invalid={passwordTooShort}
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
            />
            {passwordTooShort && (
              <p className="mt-1 text-xs text-danger">At least 8 characters required.</p>
            )}
          </Field>

          <Field label="Confirm password *">
            <PasswordInput
              className="h-10"
              autoComplete="new-password"
              placeholder="Re-enter your password"
              required
              minLength={8}
              invalid={passwordsMismatch}
              value={form.confirmPassword}
              onChange={(e) => set('confirmPassword', e.target.value)}
            />
            {passwordsMismatch && (
              <p className="mt-1 text-xs text-danger">Passwords do not match.</p>
            )}
          </Field>

          {stepError && <ErrorNote>{stepError}</ErrorNote>}

          <Button type="submit" className="mt-1 h-10 w-full">
            Continue
            <ArrowRight className="size-4" strokeWidth={1.75} />
          </Button>
        </form>
      ) : (
        <form onSubmit={submit} className="relative space-y-4">
          <Field label="Delivery city">
            <select
              className="input h-10"
              value={form.city}
              onChange={(e) => set('city', e.target.value)}
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Dietary preference">
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(DIET_LABEL) as Diet[]).map((d) => {
                const active = form.diet === d;
                return (
                  <button
                    type="button"
                    key={d}
                    aria-pressed={active}
                    onClick={() => set('diet', d)}
                    className={`flex items-center justify-between rounded-md border px-3 py-2 text-sm transition-colors ${
                      active
                        ? 'border-brand bg-brand-soft font-medium text-brand-deep'
                        : 'border-line bg-surface text-ink-soft hover:bg-subtle'
                    }`}
                  >
                    <span>{DIET_LABEL[d]}</span>
                    {active && <Check className="size-3.5 text-brand" strokeWidth={2.2} />}
                  </button>
                );
              })}
            </div>
          </Field>

          <Field label="Allergies" hint="Optional — select any you want filtered out.">
            <div className="flex flex-wrap gap-1.5">
              {ALL_ALLERGENS.map((a) => {
                const on = form.allergens.includes(a);
                return (
                  <button
                    type="button"
                    key={a}
                    aria-pressed={on}
                    onClick={() =>
                      set(
                        'allergens',
                        on ? form.allergens.filter((x) => x !== a) : [...form.allergens, a],
                      )
                    }
                    className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                      on
                        ? 'border-brand bg-brand-soft font-medium text-brand-deep'
                        : 'border-line bg-surface text-ink-soft hover:bg-subtle'
                    }`}
                  >
                    {allergenLabel(a)}
                  </button>
                );
              })}
            </div>
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Budget per order (₹)" hint="Optional">
              <input
                className="input h-10"
                type="number"
                min={1}
                inputMode="numeric"
                placeholder="e.g. 500"
                value={form.budget}
                onChange={(e) => set('budget', e.target.value)}
              />
            </Field>
            <Field label="Delivery address" hint="Optional">
              <input
                className="input h-10"
                autoComplete="street-address"
                placeholder="Street, area"
                value={form.address}
                onChange={(e) => set('address', e.target.value)}
              />
            </Field>
          </div>

          {/* Honeypot: off-screen and skipped by keyboard and screen readers. */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label>
              Website
              <input
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={(e) => set('website', e.target.value)}
              />
            </label>
          </div>

          {error && <ErrorNote>{error}</ErrorNote>}

          <div className="flex gap-2.5 pt-1">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setStep(1)}
              className="h-10 shrink-0 px-3.5"
              disabled={busy}
            >
              <ArrowLeft className="size-4" strokeWidth={1.75} />
              Back
            </Button>
            <Button type="submit" loading={busy} className="h-10 flex-1">
              Create account
            </Button>
          </div>

          <p className="text-center text-xs text-muted">
            By creating an account you agree to the{' '}
            <Link className="underline underline-offset-2 hover:text-ink" to="/terms">
              terms of use
            </Link>{' '}
            and{' '}
            <Link className="underline underline-offset-2 hover:text-ink" to="/privacy">
              privacy policy
            </Link>
            .
          </p>
        </form>
      )}
    </AuthShell>
  );
}
