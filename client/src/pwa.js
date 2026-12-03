import { isStoreDomain } from './utils/storeDomains';

// Biztrack installs to a phone's home screen as an app. The storefront shares this build, on its
// own domain and under /store/ here, and must never be offered to a shop customer as the staff
// app, so the install details are only added to the page outside it.
export const isBiztrackApp = !isStoreDomain && !window.location.pathname.startsWith('/store/');

export function addInstallTags() {
  if (!isBiztrackApp) return;
  const head = document.head;
  const add = (tag, attrs) => { const el = document.createElement(tag); Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v)); head.appendChild(el); };
  add('link', { rel: 'manifest', href: '/manifest.webmanifest' });
  add('meta', { name: 'theme-color', content: '#0d263a' });
  // iPhone reads these when someone taps Share → Add to Home Screen.
  add('link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' });
  add('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' });
  add('meta', { name: 'mobile-web-app-capable', content: 'yes' });
  add('meta', { name: 'apple-mobile-web-app-title', content: 'Biztrack' });
  add('meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'default' });
}
