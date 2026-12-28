// Reading and watching the cookies of one site through chrome.cookies. Every call passes the
// cookie store of the managed tab, so an incognito tab shows incognito cookies.
import { cookieBelongsToHost, cookieKey, registrableDomain, siteOf } from './domain.js';

function compareText(a, b) {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function bareDomain(domain) {
  return domain.startsWith('.') ? domain.slice(1) : domain;
}

// True when the cookie is shown for this tab: the browser sends it to the host, and it is not
// partitioned or partitioned under the page's own site.
export function cookieShownForTab(cookie, tab, rules) {
  if (cookie.storeId !== tab.storeId || !cookieBelongsToHost(cookie, tab.host, rules)) {
    return false;
  }
  if (cookie.partitionKey === undefined || cookie.partitionKey === null) {
    return true;
  }
  return cookie.partitionKey.topLevelSite === siteOf(tab.url, rules);
}

// Every cookie shown for the tab, sorted by domain (without the leading dot), path and name.
export async function listCookies(tab, rules) {
  const domain = registrableDomain(tab.host, rules) ?? tab.host;
  const plain = await chrome.cookies.getAll({ domain: domain, storeId: tab.storeId });
  const partitioned = await chrome.cookies.getAll({ domain: domain, storeId: tab.storeId, partitionKey: {} });
  const byKey = new Map();
  for (const cookie of plain.concat(partitioned)) {
    if (cookieShownForTab(cookie, tab, rules)) {
      byKey.set(cookieKey(cookie), cookie);
    }
  }
  return Array.from(byKey.values()).sort(function (a, b) {
    return compareText(bareDomain(a.domain), bareDomain(b.domain)) || compareText(a.path, b.path) || compareText(a.name, b.name)
      || compareText(a.partitionKey ? a.partitionKey.topLevelSite : '', b.partitionKey ? b.partitionKey.topLevelSite : '');
  });
}

// URL the browser uses to set or remove this cookie.
export function cookieUrl(cookie) {
  return (cookie.secure === true ? 'https' : 'http') + '://' + bareDomain(cookie.domain) + cookie.path;
}

// Calls onChange at most once per animation frame while cookies of the tab's site change.
// Returns the function that stops watching.
export function watchCookies(tab, rules, onChange) {
  let scheduled = false;
  const listener = function (change) {
    if (!cookieShownForTab(change.cookie, tab, rules) || scheduled) {
      return;
    }
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      onChange();
    });
  };
  chrome.cookies.onChanged.addListener(listener);
  return function () {
    chrome.cookies.onChanged.removeListener(listener);
  };
}
