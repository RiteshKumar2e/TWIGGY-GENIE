import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../brand/Logo';
import { CONTACT_EMAIL } from '../lib/site';

const UPDATED = '21 December 2026';

function Contact() {
  return CONTACT_EMAIL ? (
    <a className="font-medium text-brand-deep underline underline-offset-2" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
  ) : (
    <span>the contact address published by whoever operates this deployment</span>
  );
}

function LegalShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link to="/" aria-label="Twiggy Genie home"><Logo height={28} /></Link>
          <Link to="/" className="text-sm text-muted hover:text-ink">Back to Twiggy Genie</Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl text-ink">{title}</h1>
        <p className="mt-1 text-sm text-muted">Last updated {UPDATED}</p>
        <div className="legal mt-8 space-y-6 text-[15px] text-ink-soft [&_h2]:mb-2 [&_h2]:text-base [&_h2]:text-ink [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-1">{children}</div>
        <p className="mt-12 border-t border-line pt-6 text-sm text-muted">
          <Link to="/privacy" className="hover:text-ink">Privacy policy</Link>
          <span className="mx-2" aria-hidden>·</span>
          <Link to="/terms" className="hover:text-ink">Terms of use</Link>
        </p>
      </main>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <LegalShell title="Privacy policy">
      <section>
        <h2>What we collect</h2>
        <ul>
          <li><strong>Account:</strong> your email address and a one-way hash of your password. We never store the password itself.</li>
          <li><strong>Profile:</strong> name, city, delivery address, diet, allergies and budget, if you give them. These are used to filter dishes and to check every order.</li>
          <li><strong>Orders and cart:</strong> what you add, what you order, and each status change.</li>
          <li><strong>Genie conversations:</strong> the messages you send Genie and its replies, so you can return to a conversation.</li>
        </ul>
      </section>
      <section>
        <h2>Who it is shared with</h2>
        <p>When you message Genie, the conversation and the restaurant and menu data it needs are sent to the AI model provider that generates replies (Groq or Google, depending on configuration). They process it to produce the reply. Nothing else is shared, and we don't sell personal data.</p>
      </section>
      <section>
        <h2>Cookies and tracking</h2>
        <p>Twiggy Genie sets no cookies and runs no analytics or advertising trackers. Your sign-in token is kept in your browser's local storage and removed when you log out.</p>
      </section>
      <section>
        <h2>Security</h2>
        <p>Traffic is encrypted with HTTPS. Sign-in tokens expire, and logging out revokes them. Orders need an explicit confirmation that is tied to the exact cart you reviewed.</p>
      </section>
      <section>
        <h2>Keeping and deleting your data</h2>
        <p>We keep your data while your account exists. To get a copy, correct it or have your account and its data deleted, write to <Contact />.</p>
      </section>
    </LegalShell>
  );
}

export function TermsPage() {
  return (
    <LegalShell title="Terms of use">
      <section>
        <h2>The service</h2>
        <p>Twiggy Genie lets you find restaurants and dishes and place food orders, either yourself or by asking Genie, an AI assistant. Genie can search, build a cart and prepare an order, but it never places one until you confirm it.</p>
      </section>
      <section>
        <h2>Orders</h2>
        <p>Before you confirm, you see every item, the fees, the total and the estimated delivery time. Confirmations expire and only work for the cart you reviewed. Orders over ₹2,000 need a second confirmation. You can cancel an order until the restaurant starts preparing it.</p>
      </section>
      <section>
        <h2>Allergens and diet</h2>
        <p>Allergen and diet information comes from restaurant menu data. We filter on it strictly, and dishes with missing information are excluded, but kitchens can make mistakes and cross-contact can happen. If you have a severe allergy, confirm with the restaurant before you eat.</p>
      </section>
      <section>
        <h2>Estimates</h2>
        <p>Delivery times are estimates based on preparation time and distance. Prices and availability come from the restaurant and may change.</p>
      </section>
      <section>
        <h2>Your account</h2>
        <p>Keep your password private. You are responsible for orders placed from your account. Don't use automated tools to create accounts or try to get around order confirmation.</p>
      </section>
      <section>
        <h2>Contact</h2>
        <p>Questions about these terms: <Contact />.</p>
      </section>
    </LegalShell>
  );
}
