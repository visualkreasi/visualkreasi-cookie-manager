// Host access per site. The extension asks access only for the domains a cookie of the site can
// be on: the host and its parent domains down to the registrable domain (measured in Brave 159:
// access to the host alone does not show cookies of its parent domains).
import { cookieDomains } from './domain.js';

// "*://<domain>/*" for every domain a cookie of this host can be on (http and https).
export function accessPatterns(host, rules) {
  return cookieDomains(host, rules).map(function (domain) { return '*://' + domain + '/*'; });
}

export function hasAccess(host, rules) {
  return chrome.permissions.contains({ origins: accessPatterns(host, rules) });
}

// Must be called inside the click handler, before any await: the browser shows its permission
// dialog only during a user action.
export function requestAccess(host, rules) {
  return chrome.permissions.request({ origins: accessPatterns(host, rules) });
}

// Host of a "*://<host>/*" pattern, or null for any other pattern.
export function patternHost(pattern) {
  const match = /^\*:\/\/([^/*]+)\/\*$/.exec(pattern);
  return match === null ? null : match[1];
}

// Granted origin patterns, sorted.
export async function grantedOrigins() {
  const all = await chrome.permissions.getAll();
  return (all.origins || []).slice().sort();
}

// Other granted sites that lose access when this host's patterns are removed: sites whose own
// patterns include one of this host's patterns (a shared parent domain). Sorted.
export async function sitesLosingAccess(host, rules) {
  const own = accessPatterns(host, rules);
  const losing = [];
  for (const origin of await grantedOrigins()) {
    const other = patternHost(origin);
    if (other === null || own.includes(origin)) {
      continue;
    }
    const shared = accessPatterns(other, rules).some(function (pattern) { return own.includes(pattern); });
    if (shared) {
      losing.push(other);
    }
  }
  return losing.sort();
}

export function removeAccess(patterns) {
  return chrome.permissions.remove({ origins: patterns });
}
