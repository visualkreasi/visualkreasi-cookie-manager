// Domain rules for "the cookies of this site": which domains a cookie for a host can be on, and
// which cookies the browser sends to a host. Pure functions, no browser APIs.

// Splits Public Suffix List rules into exact rules ("com"), wildcard rules ("*.ck", stored
// without "*.") and exception rules ("!www.ck", stored without "!").
export function makeRules(list) {
  const exact = new Set();
  const wildcard = new Set();
  const exception = new Set();
  for (const rule of list) {
    if (rule.startsWith('!')) {
      exception.add(rule.slice(1));
    } else if (rule.startsWith('*.')) {
      wildcard.add(rule.slice(2));
    } else {
      exact.add(rule);
    }
  }
  return { exact: exact, wildcard: wildcard, exception: exception };
}

function normalizeHost(host) {
  const lower = host.toLowerCase();
  return lower.endsWith('.') ? lower.slice(0, -1) : lower;
}

// IPv4 in dotted decimal (as URL.hostname writes it) or IPv6 in brackets.
export function isIpAddress(host) {
  if (host.startsWith('[') && host.endsWith(']')) {
    return true;
  }
  const parts = host.split('.');
  if (parts.length !== 4) {
    return false;
  }
  return parts.every(function (part) {
    return /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255;
  });
}

// Number of labels of the public suffix of the host (Public Suffix List algorithm: an exception
// rule wins; otherwise the longest matching exact or wildcard rule; otherwise the rule "*").
function publicSuffixLength(labels, rules) {
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    if (rules.exception.has(candidate)) {
      return labels.length - i - 1;
    }
  }
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join('.');
    if (rules.exact.has(candidate)) {
      return labels.length - i;
    }
    if (i + 1 < labels.length && rules.wildcard.has(labels.slice(i + 1).join('.'))) {
      return labels.length - i;
    }
  }
  return 1;
}

// The registrable domain (public suffix plus one label), or null for IP addresses, hosts with a
// single label, and hosts that are themselves a public suffix.
export function registrableDomain(host, rules) {
  const name = normalizeHost(host);
  if (name === '' || isIpAddress(name)) {
    return null;
  }
  const labels = name.split('.');
  if (labels.length < 2 || labels.some(function (label) { return label === ''; })) {
    return null;
  }
  const suffix = publicSuffixLength(labels, rules);
  if (suffix >= labels.length) {
    return null;
  }
  return labels.slice(labels.length - suffix - 1).join('.');
}

// The host first, then each parent domain down to the registrable domain. A host without a
// registrable domain gives only itself.
export function cookieDomains(host, rules) {
  const name = normalizeHost(host);
  const registrable = registrableDomain(name, rules);
  if (registrable === null) {
    return [name];
  }
  const domains = [];
  let current = name;
  while (current !== registrable) {
    domains.push(current);
    current = current.slice(current.indexOf('.') + 1);
  }
  domains.push(registrable);
  return domains;
}

// "scheme://registrable-domain" of an http or https URL ("scheme://host" when the host has no
// registrable domain), as the browser writes partitionKey.topLevelSite; null for other URLs.
export function siteOf(url, rules) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const registrable = registrableDomain(parsed.hostname, rules);
  return parsed.protocol + '//' + (registrable === null ? normalizeHost(parsed.hostname) : registrable);
}

// True when the browser sends this cookie to this host (for some path): a host-only cookie of
// exactly the host, or a domain cookie of the host or one of its parents down to the
// registrable domain.
export function cookieBelongsToHost(cookie, host, rules) {
  const name = normalizeHost(host);
  const domain = normalizeHost(cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain);
  if (cookie.hostOnly === true) {
    return domain === name;
  }
  return cookieDomains(name, rules).includes(domain);
}

// Identifies one cookie: the same name can exist on several domains, paths, partitions and
// cookie stores.
export function cookieKey(cookie) {
  const partition = cookie.partitionKey && typeof cookie.partitionKey.topLevelSite === 'string' ? cookie.partitionKey.topLevelSite : '';
  return cookie.name + '|' + cookie.domain + '|' + cookie.path + '|' + partition + '|' + cookie.storeId;
}
