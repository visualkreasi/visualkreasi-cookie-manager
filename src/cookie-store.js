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

// Details for cookies.set from SetDetails (the shape cookie-import.js and the form produce):
// url from the domain (the tab's host for host-only cookies), domain only for domain cookies,
// expirationDate only for persistent cookies, partitionKey only for partitioned cookies.
function setArguments(tab, details) {
  const domain = details.hostOnly === true ? tab.host : details.domain;
  const set = {
    url: cookieUrl({ domain: domain, path: details.path, secure: details.secure }),
    name: details.name,
    value: details.value,
    path: details.path,
    secure: details.secure,
    httpOnly: details.httpOnly,
    sameSite: details.sameSite,
    storeId: tab.storeId,
  };
  if (details.hostOnly !== true) {
    set.domain = details.domain;
  }
  if (details.expirationDate !== undefined) {
    set.expirationDate = details.expirationDate;
  }
  if (details.partitionKey !== undefined) {
    set.partitionKey = details.partitionKey;
  }
  return set;
}

// Key a cookie set from these details will have (the browser writes domain cookies with a
// leading dot).
export function detailsKey(tab, details) {
  return cookieKey({
    name: details.name,
    domain: details.hostOnly === true ? tab.host : '.' + details.domain,
    path: details.path,
    partitionKey: details.partitionKey,
    storeId: tab.storeId,
  });
}

async function exists(tab, cookie) {
  const query = { name: cookie.name, storeId: tab.storeId, domain: bareDomain(cookie.domain) };
  if (cookie.partitionKey !== undefined && cookie.partitionKey !== null) {
    query.partitionKey = cookie.partitionKey;
  }
  const found = await chrome.cookies.getAll(query);
  const key = cookieKey(cookie);
  return found.some(function (other) { return cookieKey(other) === key; });
}

// Deletes exactly this cookie: the same name, domain, path, partition and store set again with
// an expiry in the past. chrome.cookies.remove is not used: it deletes every cookie with that
// name the browser would send to the URL (measured in Brave and Chrome 159: removing "dup" at
// /admin also deleted "dup" at / and "dup" of the parent domain).
async function removeExact(tab, cookie) {
  // A cookie with an empty name needs a non-empty value: the browser refuses an empty name with
  // an empty value (measured in Brave, Chrome and Edge 159).
  const details = {
    name: cookie.name,
    value: cookie.name === '' ? 'x' : '',
    domain: bareDomain(cookie.domain),
    hostOnly: cookie.hostOnly,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    expirationDate: 1,
  };
  if (cookie.partitionKey !== undefined && cookie.partitionKey !== null) {
    details.partitionKey = cookie.partitionKey;
  }
  let message = '';
  await chrome.cookies.set(setArguments(tab, details)).catch(function (error) {
    message = error && error.message ? error.message : String(error);
  });
  if (await exists(tab, cookie)) {
    return { ok: false, error: message === '' ? chrome.i18n.getMessage('errorRefused') : message };
  }
  return { ok: true };
}

// Sets the cookie. When it replaces another cookie (old) under a different key (rename, other
// domain or path), the old cookie is deleted only after the new one exists. The cookie that
// cookies.set returns is not used to decide this: it can be another cookie with the same name
// (measured in Brave 159), so the key comes from the details and the new cookie is looked up.
export async function saveCookie(tab, old, details) {
  let message = '';
  const result = await chrome.cookies.set(setArguments(tab, details)).catch(function (error) {
    message = error && error.message ? error.message : String(error);
    return null;
  });
  const written = {
    name: details.name,
    domain: details.hostOnly === true ? tab.host : '.' + details.domain,
    path: details.path,
    partitionKey: details.partitionKey,
    storeId: tab.storeId,
  };
  if (message !== '' || result === null || result === undefined || !(await exists(tab, written))) {
    return { ok: false, error: message === '' ? chrome.i18n.getMessage('errorRefused') : message };
  }
  if (old !== null && cookieKey(old) !== cookieKey(written)) {
    const removed = await removeExact(tab, old);
    if (!removed.ok) {
      return { ok: false, error: chrome.i18n.getMessage('errorOldNotDeleted', [removed.error]) };
    }
  }
  return { ok: true };
}

// Deletes each cookie exactly (see removeExact).
export async function removeCookies(tab, cookies) {
  let removed = 0;
  const failed = [];
  for (const cookie of cookies) {
    const result = await removeExact(tab, cookie);
    if (result.ok) {
      removed += 1;
    } else {
      failed.push({ key: cookieKey(cookie), error: result.error });
    }
  }
  return { removed: removed, failed: failed };
}

// True while the tab still shows the managed host. Every write checks it first.
export async function sameHost(tab) {
  const current = await chrome.tabs.get(tab.id).catch(function () { return null; });
  if (current === null || typeof current.url !== 'string') {
    return false;
  }
  try {
    return new URL(current.url).hostname === tab.host;
  } catch {
    return false;
  }
}
