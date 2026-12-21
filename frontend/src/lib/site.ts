export const SITE_NAME = 'Twiggy Genie';

/** Public contact address for privacy and support requests. Set VITE_CONTACT_EMAIL at build time. */
export const CONTACT_EMAIL: string | undefined = (import.meta.env.VITE_CONTACT_EMAIL as string | undefined)?.trim() || undefined;

export const DEFAULT_DESCRIPTION =
  'Order food that fits your diet, allergies and budget. Ask Genie or browse restaurants yourself, and review every order before it is placed.';
