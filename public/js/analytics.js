// Cloudflare Web Analytics, cookieless and by-country only. Loaded ONLY when a token is configured.
// Nothing else on the page tracks anything. (Needs https://static.cloudflareinsights.com and
// https://cloudflareinsights.com allowed in the CSP in public/_headers.)
export function loadAnalytics(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/i.test(token)) return false; // empty / malformed: do nothing
  if (document.querySelector('script[data-cf-beacon]')) return true;
  const s = document.createElement('script');
  s.defer = true;
  s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
  s.setAttribute('data-cf-beacon', JSON.stringify({ token }));
  document.head.appendChild(s);
  return true;
}
