import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { DEFAULT_DESCRIPTION, SITE_NAME } from '../lib/site';

type Meta = { title: string; description?: string; noindex?: boolean };

// First match wins. Signed-in pages are noindex: they're private and need an account to render.
const ROUTES: [RegExp, Meta][] = [
  [/^\/(welcome)?$/, { title: `${SITE_NAME}: food that fits your diet, allergies and budget` }],
  [/^\/login$/, { title: 'Sign in', description: 'Sign in to Twiggy Genie to discover and order food your way.' }],
  [/^\/(signup|register)$/, { title: 'Create your account', description: 'Create a Twiggy Genie account to discover food that fits your taste, preferences and budget.' }],
  [/^\/admin\/login$/, { title: 'Administration sign in', noindex: true }],
  [/^\/admin/, { title: 'Administration', noindex: true }],
  [/^\/privacy$/, { title: 'Privacy policy', description: 'What Twiggy Genie collects, why, who it is shared with and how to have it deleted.' }],
  [/^\/terms$/, { title: 'Terms of use', description: 'The terms for using Twiggy Genie, including how ordering and allergen information work.' }],
  [/^\/genie/, { title: 'Genie', noindex: true }],
  [/^\/restaurants\/[^/]+$/, { title: 'Menu', noindex: true }],
  [/^\/restaurants$/, { title: 'Restaurants', noindex: true }],
  [/^\/cart$/, { title: 'Cart', noindex: true }],
  [/^\/checkout$/, { title: 'Checkout', noindex: true }],
  [/^\/orders\/[^/]+$/, { title: 'Order status', noindex: true }],
  [/^\/orders\/[^/]+\/track$/, { title: 'Track your order', noindex: true }],
  [/^\/track$/, { title: 'Track order', noindex: true }],
  [/^\/favourites$/, { title: 'Favourites', noindex: true }],
  [/^\/group-order$/, { title: 'Group order', noindex: true }],
  [/^\/help$/, { title: 'Help & support', noindex: true }],
  [/^\/orders$/, { title: 'Your orders', noindex: true }],
  [/^\/profile$/, { title: 'Account', noindex: true }],
  [/^\/dashboard$/, { title: 'Dashboard', noindex: true }],
  [/^\/dashboard\/orders\/[^/]+$/, { title: 'Order status', noindex: true }],
  [/^\/dashboard\/orders$/, { title: 'Your orders', noindex: true }],
  [/^\/dashboard\/cart$/, { title: 'Cart', noindex: true }],
  [/^\/dashboard\/(profile|addresses|preferences)$/, { title: 'Account', noindex: true }],
  [/^\/group\/[^/]+$/, { title: 'Group order', noindex: true }],
];
const NOT_FOUND: Meta = { title: 'Page not found', noindex: true };

function setMeta(name: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.name = name;
    document.head.appendChild(el);
  }
  el.content = content;
}

/** Keeps document.title, the meta description and robots in step with the route. */
export function RouteMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const meta = ROUTES.find(([re]) => re.test(pathname))?.[1] ?? NOT_FOUND;
    document.title = meta.title.startsWith(SITE_NAME) ? meta.title : `${meta.title} · ${SITE_NAME}`;
    setMeta('description', meta.description ?? DEFAULT_DESCRIPTION);
    setMeta('robots', meta.noindex ? 'noindex' : 'index, follow');
  }, [pathname]);
  return null;
}

/** Pages whose title depends on data (a restaurant name, an order number) refine it here. */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (title) document.title = `${title} · ${SITE_NAME}`;
  }, [title]);
}
