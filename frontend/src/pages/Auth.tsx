import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check } from 'lucide-react';
import { ApiError, adminApi, api, errorMessage } from '../lib/api';
import { useAuth } from '../store/auth';
import { useAdminAuth } from '../store/admin';
import { AuthSplitLayout } from '../components/AuthSplitLayout';
import { PasswordInput } from '../components/PasswordInput';
import { Button, ErrorNote } from '../components/ui';
import type { Profile } from '../lib/types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function useFinish() {
  const setToken = useAuth((s) => s.setToken);
  const setAdminToken = useAdminAuth((s) => s.setToken);
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  return (token: string, profile: Profile, fallback = '/dashboard') => {
    qc.clear();
    if (profile.role === 'admin' || profile.role === 'superadmin') {
      setToken(null);
      setAdminToken(token);
      nav('/admin', { replace: true });
      return;
    }
    setAdminToken(null);
    setToken(token);
    qc.setQueryData(['profile'], profile);
    const from = loc.state?.from;
    const dest = from?.startsWith('/') && !from.startsWith('//') && !from.startsWith('/admin')
      ? from
      : fallback;
    nav(dest, { replace: true });
  };
}

function FormLabel({
  htmlFor,
  label,
  required,
}: {
  htmlFor: string;
  label: string;
  required?: boolean;
}) {
  return (
    <label htmlFor={htmlFor} className="block text-[13px] font-medium text-ink-soft">
      {label}
      {required && (
        <span className="ml-0.5 text-brand" aria-hidden="true">
          *
        </span>
      )}
    </label>
  );
}

export function Login() {
  const finish = useFinish();
  const setToken = useAuth((s) => s.setToken);
  const setAdminToken = useAdminAuth((s) => s.setToken);
  const qc = useQueryClient();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [touched, setTouched] = useState({ email: false, password: false });
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  // A genuine session for the server's seeded demo customer. The browser sends no credentials:
  // the server decides which account, and it is always an ordinary customer.
  const exploreDemo = async () => {
    setDemoBusy(true);
    setDemoError(null);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/demo', { method: 'POST' });
      finish(r.token, r.profile, '/dashboard');
    } catch (err) {
      setDemoError(err instanceof ApiError && err.status === 404 ? 'Demo access is not available on this server.' : errorMessage(err));
    } finally {
      setDemoBusy(false);
    }
  };

  const showEmailError =
    (touched.email || submitted) &&
    (!email.trim() || !EMAIL_RE.test(email.trim()));
  const emailError = !email.trim()
    ? 'Please enter your email address.'
    : 'Please enter a valid email address.';

  const showPasswordError = (touched.password || submitted) && !password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    setError(null);

    if (!email.trim() || !EMAIL_RE.test(email.trim()) || !password) {
      return;
    }

    setBusy(true);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/login', {
        method: 'POST',
        json: { email: email.trim(), password },
      });
      finish(r.token, r.profile);
    } catch (err) {
      // The customer API refuses administrator accounts. If the same credentials are valid on the
      // admin API, the server has confirmed the role: open the admin portal instead of failing.
      if (err instanceof ApiError && err.status === 401) {
        try {
          const a = await adminApi<{ token: string }>('/api/admin/auth/login', {
            method: 'POST',
            json: { email: email.trim(), password },
          });
          qc.clear();
          setToken(null);
          setAdminToken(a.token);
          nav('/admin', { replace: true });
          return;
        } catch {
          /* not an administrator either: show the original error */
        }
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthSplitLayout
      imageSrc="/images/auth-login.jpg"
      imageAlt="Warmly lit Indian cuisine served in handmade stoneware bowls on a linen table"
      visualHeadline="Good food brings us closer."
      visualCopy="Discover restaurants and dishes that fit the way you eat."
      title="Welcome back."
      subtitle="Your next favourite meal is just around the corner."
      footer={
        <p>
          New to Twiggy Genie?{' '}
          <Link
            to="/register"
            className="font-medium text-brand underline decoration-brand/40 underline-offset-4 transition-colors hover:text-brand-deep hover:decoration-brand-deep"
          >
            Create an account
          </Link>
        </p>
      }
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        <div className="space-y-1.5">
          <FormLabel htmlFor="login-email" label="Email address" required />
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            required
            aria-invalid={showEmailError || undefined}
            aria-describedby={showEmailError ? 'login-email-error' : undefined}
            className={`input h-11 ${
              showEmailError
                ? 'border-danger focus:border-danger focus:shadow-[0_0_0_3px_rgb(164_80_74/0.14)]'
                : ''
            }`}
            value={email}
            onBlur={() => setTouched((t) => ({ ...t, email: true }))}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
          />
          {showEmailError && (
            <p id="login-email-error" className="text-xs text-danger">
              {emailError}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <FormLabel htmlFor="login-password" label="Password" required />
          <PasswordInput
            id="login-password"
            name="password"
            className="h-11"
            autoComplete="current-password"
            placeholder="Enter your password"
            required
            invalid={showPasswordError}
            aria-describedby={showPasswordError ? 'login-password-error' : undefined}
            value={password}
            onBlur={() => setTouched((t) => ({ ...t, password: true }))}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
          />
          {showPasswordError && (
            <p id="login-password-error" className="text-xs text-danger">
              Please enter your password.
            </p>
          )}
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}

        <Button
          type="submit"
          loading={busy}
          className="mt-1 h-11 w-full rounded-[6px] text-[0.9375rem] font-medium tracking-[0.005em]"
        >
          <span>Sign in</span>
          {!busy && <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />}
        </Button>
      </form>

      <div className="mt-6">
        <div className="flex items-center gap-3 text-xs text-muted" aria-hidden="true">
          <span className="h-px flex-1 bg-line" />
          or
          <span className="h-px flex-1 bg-line" />
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => void exploreDemo()}
          loading={demoBusy}
          disabled={busy}
          aria-describedby="demo-account-note"
          className="mt-5 h-11 w-full rounded-[6px] text-[0.9375rem] font-medium"
        >
          Explore Demo Account
        </Button>
        <p id="demo-account-note" className="mt-2 text-center text-xs leading-relaxed text-muted">
          Explore Twiggy Genie with a ready-to-use demo account. No registration required.
        </p>
        {demoError && <div className="mt-3"><ErrorNote>{demoError}</ErrorNote></div>}
      </div>
    </AuthSplitLayout>
  );
}

export function Signup() {
  const finish = useFinish();
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    website: '', // honeypot for bot protection
  });
  const [touched, setTouched] = useState({
    name: false,
    email: false,
    password: false,
    confirmPassword: false,
  });
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<{ message: string; isDuplicate?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (error) setError(null);
  };

  const nameInvalid = (touched.name || submitted) && !form.name.trim();
  const emailInvalid =
    (touched.email || submitted) &&
    (!form.email.trim() || !EMAIL_RE.test(form.email.trim()));
  const emailError = !form.email.trim()
    ? 'Please enter your email address.'
    : 'Please enter a valid email address.';

  const passwordLongEnough = form.password.length >= 8;
  const passwordInvalid = (touched.password || submitted) && !passwordLongEnough;

  const confirmInvalid =
    (touched.confirmPassword || submitted) &&
    (!form.confirmPassword || form.password !== form.confirmPassword);
  const confirmError = !form.confirmPassword
    ? 'Please confirm your password.'
    : 'Passwords do not match.';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    setError(null);

    if (
      !form.name.trim() ||
      !form.email.trim() ||
      !EMAIL_RE.test(form.email.trim()) ||
      !passwordLongEnough ||
      form.password !== form.confirmPassword
    ) {
      return;
    }

    setBusy(true);
    try {
      const r = await api<{ token: string; profile: Profile }>('/api/auth/signup', {
        method: 'POST',
        json: {
          email: form.email.trim(),
          password: form.password,
          name: form.name.trim(),
          website: form.website || undefined,
        },
      });
      finish(r.token, r.profile);
    } catch (err) {
      const isDuplicate =
        err instanceof ApiError &&
        (err.code === 'EMAIL_TAKEN' || err.status === 409);
      setError({ message: errorMessage(err), isDuplicate });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthSplitLayout
      imageSrc="/images/auth-register.jpg"
      imageAlt="Freshly prepared artisanal Indian meal with chutneys and warm flatbread on pale stone"
      visualHeadline="Thoughtfully chosen, effortlessly ordered."
      visualCopy="Save your preferences once and enjoy menus tailored to your table."
      title="Create your Twiggy Genie account."
      subtitle="Discover food that fits your taste, preferences and budget."
      footer={
        <p>
          Already have an account?{' '}
          <Link
            to="/login"
            className="font-medium text-brand underline decoration-brand/40 underline-offset-4 transition-colors hover:text-brand-deep hover:decoration-brand-deep"
          >
            Sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={submit} className="relative space-y-4" noValidate>
        <div className="space-y-1.5">
          <FormLabel htmlFor="register-name" label="Full name" required />
          <input
            id="register-name"
            name="name"
            type="text"
            autoComplete="name"
            placeholder="Your full name"
            required
            aria-invalid={nameInvalid || undefined}
            aria-describedby={nameInvalid ? 'register-name-error' : undefined}
            className={`input h-11 ${
              nameInvalid
                ? 'border-danger focus:border-danger focus:shadow-[0_0_0_3px_rgb(164_80_74/0.14)]'
                : ''
            }`}
            value={form.name}
            onBlur={() => setTouched((t) => ({ ...t, name: true }))}
            onChange={(e) => set('name', e.target.value)}
          />
          {nameInvalid && (
            <p id="register-name-error" className="text-xs text-danger">
              Please enter your full name.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <FormLabel htmlFor="register-email" label="Email address" required />
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            required
            aria-invalid={emailInvalid || undefined}
            aria-describedby={emailInvalid ? 'register-email-error' : undefined}
            className={`input h-11 ${
              emailInvalid
                ? 'border-danger focus:border-danger focus:shadow-[0_0_0_3px_rgb(164_80_74/0.14)]'
                : ''
            }`}
            value={form.email}
            onBlur={() => setTouched((t) => ({ ...t, email: true }))}
            onChange={(e) => set('email', e.target.value)}
          />
          {emailInvalid && (
            <p id="register-email-error" className="text-xs text-danger">
              {emailError}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <FormLabel htmlFor="register-password" label="Password" required />
          <PasswordInput
            id="register-password"
            name="new-password"
            className="h-11"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            required
            minLength={8}
            invalid={passwordInvalid}
            aria-describedby="register-password-hint"
            value={form.password}
            onBlur={() => setTouched((t) => ({ ...t, password: true }))}
            onChange={(e) => set('password', e.target.value)}
          />
          <p
            id="register-password-hint"
            className={`flex items-center gap-1.5 text-xs transition-colors ${
              passwordInvalid
                ? 'text-danger'
                : passwordLongEnough
                  ? 'text-success'
                  : 'text-muted'
            }`}
          >
            {passwordLongEnough && (
              <Check className="size-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
            )}
            <span>Must be at least 8 characters.</span>
          </p>
        </div>

        <div className="space-y-1.5">
          <FormLabel htmlFor="register-confirm" label="Confirm password" required />
          <PasswordInput
            id="register-confirm"
            name="confirm-password"
            className="h-11"
            autoComplete="new-password"
            placeholder="Re-enter your password"
            required
            minLength={8}
            invalid={confirmInvalid}
            aria-describedby={confirmInvalid ? 'register-confirm-error' : undefined}
            value={form.confirmPassword}
            onBlur={() => setTouched((t) => ({ ...t, confirmPassword: true }))}
            onChange={(e) => set('confirmPassword', e.target.value)}
          />
          {confirmInvalid && (
            <p id="register-confirm-error" className="text-xs text-danger">
              {confirmError}
            </p>
          )}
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

        {error && (
          <ErrorNote>
            <span>{error.message}</span>
            {error.isDuplicate && (
              <>
                {' '}
                <Link
                  to="/login"
                  className="font-medium underline underline-offset-2 hover:text-ink"
                >
                  Sign in instead
                </Link>
              </>
            )}
          </ErrorNote>
        )}

        <Button
          type="submit"
          loading={busy}
          className="mt-2 h-11 w-full rounded-[6px] text-[0.9375rem] font-medium tracking-[0.005em]"
        >
          <span>Create account</span>
          {!busy && <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />}
        </Button>

        <p className="pt-1 text-xs leading-relaxed text-muted">
          You can set dietary preferences, allergies and delivery addresses anytime in your
          profile. By continuing, you agree to the{' '}
          <Link
            className="underline decoration-line underline-offset-2 transition-colors hover:text-ink"
            to="/terms"
          >
            terms of use
          </Link>{' '}
          and{' '}
          <Link
            className="underline decoration-line underline-offset-2 transition-colors hover:text-ink"
            to="/privacy"
          >
            privacy policy
          </Link>
          .
        </p>
      </form>
    </AuthSplitLayout>
  );
}
