import { Link } from 'react-router-dom';
import { Logo } from '../brand/Logo';
import { useAuth } from '../store/auth';

export function NotFound() {
  const signedIn = Boolean(useAuth((s) => s.token));
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-5xl items-center px-4">
          <Link to="/" aria-label="Twiggy Genie home"><Logo height={28} /></Link>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-16">
        <p className="text-sm font-medium text-muted">Error 404</p>
        <h1 className="mt-2 text-2xl text-ink">We couldn't find that page</h1>
        <p className="mt-2 text-ink-soft">The link may be mistyped, or the page may have moved. Orders and carts are only visible when you're signed in.</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link to={signedIn ? '/genie' : '/'} className="inline-flex h-10 items-center rounded-md bg-brand px-4 text-sm font-medium text-surface hover:bg-brand-deep">
            {signedIn ? 'Back to Genie' : 'Go to the home page'}
          </Link>
          {signedIn && <Link to="/orders" className="inline-flex h-10 items-center rounded-md border border-line bg-surface px-4 text-sm text-ink-soft hover:bg-subtle">Your orders</Link>}
        </div>
      </main>
    </div>
  );
}
