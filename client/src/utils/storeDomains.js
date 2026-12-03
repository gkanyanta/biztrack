// Store domains serve the public storefront straight away, with no admin. Shared by the router and
// the app install (PWA) setup, which must never offer a shop customer the staff app.
export const STORE_DOMAINS = { 'store.privtech.net': 'privtech-solutions' };
export const isStoreDomain = typeof window !== 'undefined' && window.location.hostname in STORE_DOMAINS;
