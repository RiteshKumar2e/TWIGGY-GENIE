import { Link } from 'react-router-dom';
import { ChevronDown, LifeBuoy, Mail, MapPin, MessagesSquare, Receipt, ShieldCheck } from 'lucide-react';
import { PageHeader } from '../components/DashboardShell';
import { CONTACT_EMAIL } from '../lib/site';

/** Answers describe how this app actually behaves; keep them in step with the backend rules. */
const FAQ: Array<{ topic: string; icon: typeof Receipt; items: Array<{ q: string; a: React.ReactNode }> }> = [
  {
    topic: 'Orders',
    icon: Receipt,
    items: [
      { q: 'Can I cancel an order?', a: <>Yes, while it is <strong>Placed</strong> or <strong>Accepted</strong>. Once the restaurant starts preparing it, it can no longer be cancelled. Use the Cancel button on the order page or in the Genie chat.</> },
      { q: 'Why was I asked to confirm a large order twice?', a: 'Orders of ₹2,000 or more need an extra confirmation, so a big order is never placed by accident.' },
      { q: 'How do I order the same thing again?', a: <>Open <Link to="/orders" className="text-brand hover:underline">My orders</Link> or the dashboard and press Reorder. Prices and availability are checked again, and anything that no longer fits your diet is skipped.</> },
      { q: 'Can I remove an old order?', a: 'Delivered and cancelled orders can be deleted from My orders. Orders in progress cannot be deleted.' },
      { q: 'Is there a payment step?', a: 'No. This build has no payment step: orders move through a simulated kitchen and delivery, and nothing is charged.' },
    ],
  },
  {
    topic: 'Tracking',
    icon: MapPin,
    items: [
      { q: 'Is the rider on the map real?', a: 'No. The rider is simulated, not live GPS. It follows the real road route from the restaurant to your delivery pin, and its position, distance and ETA come from the server.' },
      { q: 'Why does the map say “approximate drop point”?', a: <>No delivery pin is saved, so the route ends at your city centre. Save your exact location with <Link to="/profile" className="text-brand hover:underline">Use my current location</Link> for an accurate route.</> },
      { q: 'When does the rider start moving?', a: 'When the order is out for delivery. Before that the scooter waits at the restaurant.' },
    ],
  },
  {
    topic: 'Diet and allergens',
    icon: ShieldCheck,
    items: [
      { q: 'How are allergens handled?', a: <>Allergens you exclude in <Link to="/dashboard/preferences" className="text-brand hover:underline">Food preferences</Link> are enforced on every order. A dish that contains one cannot be added to the cart, by you or by Genie.</> },
      { q: 'What does Jain mean here?', a: 'Jain excludes onion, garlic and root vegetables, on top of being vegetarian.' },
    ],
  },
  {
    topic: 'Genie',
    icon: MessagesSquare,
    items: [
      { q: 'Does Genie order without asking?', a: 'No. Genie searches menus and builds a cart, then shows a preview. Nothing is ordered until you confirm.' },
      { q: 'What if Genie is unavailable?', a: 'You can still browse restaurants, use the cart and place orders yourself. Order status and tracking keep working.' },
    ],
  },
];

export function HelpPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Support" title="Help & support" description="Quick answers about orders, tracking, allergens and Genie." />

      <div className="space-y-6">
        {FAQ.map((g) => (
          <section key={g.topic} className="card p-5">
            <h2 className="mb-2 flex items-center gap-2 text-base font-semibold text-ink"><g.icon className="size-4 text-brand" />{g.topic}</h2>
            <div className="divide-y divide-line">
              {g.items.map((it) => (
                <details key={it.q} className="group py-3">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-ink marker:hidden">
                    {it.q}
                    <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-2 text-sm leading-relaxed text-ink-soft">{it.a}</div>
                </details>
              ))}
            </div>
          </section>
        ))}

        <section className="card flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex items-start gap-3">
            <span className="grid size-10 place-items-center rounded-[8px] bg-brand-soft text-brand"><LifeBuoy className="size-5" /></span>
            <div>
              <div className="font-medium text-ink">Still need help?</div>
              <p className="text-sm text-muted">{CONTACT_EMAIL ? 'Write to us and include your order ID.' : 'Ask Genie about any order: it can check status and cancel when allowed.'}</p>
            </div>
          </div>
          {CONTACT_EMAIL ? (
            <a href={`mailto:${CONTACT_EMAIL}`} className="inline-flex items-center gap-1.5 rounded-[6px] bg-brand px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-deep"><Mail className="size-4" />{CONTACT_EMAIL}</a>
          ) : (
            <Link to="/genie" className="inline-flex items-center gap-1.5 rounded-[6px] bg-brand px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-deep"><MessagesSquare className="size-4" />Ask Genie</Link>
          )}
        </section>
        <p className="text-center text-xs text-muted">
          <Link to="/privacy" className="hover:text-ink hover:underline">Privacy</Link> · <Link to="/terms" className="hover:text-ink hover:underline">Terms</Link>
        </p>
      </div>
    </div>
  );
}
