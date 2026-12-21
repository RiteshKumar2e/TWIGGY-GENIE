import { Link } from 'react-router-dom';
import { Logo } from '../brand/Logo';
import { API_URL } from '../lib/api';
import { useReveal } from '../animations/hooks/useReveal';

const EXAMPLE = [
  { who: 'You', text: 'Something spicy under ₹300 that arrives within 30 minutes. I\'m vegetarian and allergic to peanuts.' },
  { who: 'Genie', text: 'Pav Bhaji from Urban Junction, ₹92, spice 3/5, no peanuts. With fees the total is ₹122, arriving in about 27 minutes. Shall I place it?' },
  { who: 'You', text: 'Make it two.' },
  { who: 'Genie', text: 'Updated: 2 × Pav Bhaji, total ₹214. Reply yes to order.' },
  { who: 'You', text: 'Yes.' },
];

const PRINCIPLES = [
  { title: 'Allergies are enforced, not suggested', body: 'Diet and allergen rules are checked by Twiggy\'s servers on every cart change and again before the order is placed. Jain is checked separately from vegetarian.' },
  { title: 'Nothing is ordered without your yes', body: 'Each preview carries a single-use confirmation tied to that exact cart. Change anything and it expires. Orders over ₹2,000 need a second confirmation.' },
  { title: 'Delivery times you can trust', body: 'Estimates add the kitchen\'s preparation time to travel from the restaurant, and Twiggy tells you when a figure is only approximate.' },
  { title: 'Use it from your own assistant', body: 'Claude, Cursor and other MCP clients can connect to Twiggy with your personal token and order with the same rules.' },
];

export function Landing() {
  const ref = useReveal([]);
  return (
    <div ref={ref} className="min-h-dvh bg-bg">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-6xl items-center px-5">
          <Logo height={32} />
          <nav className="ml-auto flex items-center gap-2">
            <Link to="/login" className="rounded-md px-3 py-2 text-sm text-ink-soft hover:bg-subtle">Log in</Link>
            <Link to="/signup" className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-surface hover:bg-brand-deep">Create account</Link>
          </nav>
        </div>
      </header>

      <section className="mx-auto grid max-w-6xl gap-10 px-5 py-14 md:grid-cols-[1fr_1fr] md:py-20">
        <div className="space-y-5 md:pt-6" data-reveal>
          <h1 className="text-3xl leading-tight text-ink md:text-[2.5rem]">Order food by describing what you want.</h1>
          <p className="max-w-md text-base leading-relaxed text-ink-soft">
            Genie searches real menus from 120 restaurants across six cities, keeps to your diet, allergies, budget and delivery time, and only orders once you confirm.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link to="/signup" className="inline-flex h-11 items-center rounded-md bg-brand px-5 text-sm font-medium text-surface hover:bg-brand-deep">Create an account</Link>
            <Link to="/login" className="inline-flex h-11 items-center rounded-md border border-line bg-surface px-5 text-sm font-medium text-ink hover:bg-subtle">Log in</Link>
          </div>
          <p className="text-sm text-muted">Bengaluru · Mumbai · Delhi · Hyderabad · Chennai · Pune</p>
        </div>

        <div className="card overflow-hidden" data-reveal>
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <span className="text-sm font-medium text-ink">Example conversation</span>
            <span className="text-xs text-muted">5 steps</span>
          </div>
          <ol className="divide-y divide-line">
            {EXAMPLE.map((m, i) => (
              <li key={i} className="flex gap-4 px-5 py-3.5">
                <span className="w-5 shrink-0 pt-0.5 text-xs tabular-nums text-muted">{String(i + 1).padStart(2, '0')}</span>
                <div className="min-w-0">
                  <div className={`text-xs font-medium ${m.who === 'You' ? 'text-ink' : 'text-brand-deep'}`}>{m.who}</div>
                  <p className="text-sm leading-relaxed text-ink-soft">{m.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="border-y border-line bg-subtle">
        <div className="mx-auto grid max-w-6xl gap-x-10 gap-y-8 px-5 py-14 sm:grid-cols-2 lg:grid-cols-4">
          {PRINCIPLES.map((p, i) => (
            <div key={p.title} className="space-y-2" data-reveal>
              <div className="text-xs tabular-nums text-muted">{String(i + 1).padStart(2, '0')}</div>
              <h3 className="text-base text-ink">{p.title}</h3>
              <p className="text-sm leading-relaxed text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto grid max-w-6xl items-start gap-8 px-5 py-14 md:grid-cols-2">
        <div className="space-y-3" data-reveal>
          <h2 className="text-xl text-ink">Connect an MCP client</h2>
          <p className="text-sm leading-relaxed text-ink-soft">
            Twiggy exposes eight tools over Streamable HTTP: search, menu, cart, preview, place, track and cancel. Each user connects with their own bearer token, available on the account page after you sign up.
          </p>
        </div>
        <pre className="overflow-x-auto rounded-lg border border-line bg-surface p-5 font-mono text-xs leading-relaxed text-ink-soft" data-reveal>{`{
  "mcpServers": {
    "twiggy": {
      "url": "${API_URL}/mcp",
      "headers": { "Authorization": "Bearer <your token>" }
    }
  }
}`}</pre>
      </section>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-6 text-xs text-muted">
          <Logo height={24} />
          <span>Built for India AI Open, Round 2</span>
        </div>
      </footer>
    </div>
  );
}
