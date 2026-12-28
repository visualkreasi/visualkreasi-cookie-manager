// Parsing of imported cookie text (JSON array or Netscape cookies.txt) into the details the
// browser's cookies.set takes. Every entry is checked; entries that fail a check are skipped
// with a reason. Pure functions, no browser APIs.
import { cookieBelongsToHost, registrableDomain } from './domain.js';

export const MAX_IMPORT_BYTES = 1048576;
export const MAX_IMPORT_COOKIES = 1000;
const SAME_SITE_VALUES = ['unspecified', 'no_restriction', 'lax', 'strict'];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Domain field to { domain (lowercase, no leading dot), dotted } or null when empty.
function readDomain(raw) {
  const dotted = raw.startsWith('.');
  const bare = (dotted ? raw.slice(1) : raw).toLowerCase();
  if (bare === '') {
    return null;
  }
  return { domain: bare, dotted: dotted };
}

// Details in a fixed key order; domain only for domain cookies, expirationDate only for
// persistent cookies, partitionKey only for partitioned cookies.
function makeDetails(fields) {
  const details = { name: fields.name, value: fields.value };
  if (fields.hostOnly !== true) {
    details.domain = fields.domain;
  }
  details.hostOnly = fields.hostOnly;
  details.path = fields.path;
  details.secure = fields.secure;
  details.httpOnly = fields.httpOnly;
  details.sameSite = fields.sameSite;
  if (fields.expirationDate !== undefined) {
    details.expirationDate = fields.expirationDate;
  }
  if (fields.partitionKey !== undefined) {
    details.partitionKey = fields.partitionKey;
  }
  return details;
}

// One JSON array element to { details } or { reason }.
function readJsonEntry(entry, host, rules, nowSeconds, site) {
  if (!isPlainObject(entry)) {
    return { reason: 'invalid-line' };
  }
  if (typeof entry.name !== 'string') {
    return { reason: 'invalid-name' };
  }
  if (typeof entry.value !== 'string') {
    return { reason: 'invalid-value' };
  }
  if (entry.name === '' && entry.value === '') {
    return { reason: 'invalid-name' };
  }
  if (typeof entry.domain !== 'string') {
    return { reason: 'invalid-domain' };
  }
  const domain = readDomain(entry.domain);
  if (domain === null) {
    return { reason: 'invalid-domain' };
  }
  for (const flag of ['hostOnly', 'secure', 'httpOnly', 'session']) {
    if (entry[flag] !== undefined && typeof entry[flag] !== 'boolean') {
      return { reason: 'invalid-flag' };
    }
  }
  // A host without registrable domain (IP address, localhost, a public suffix) has no domain
  // cookies: the browser writes a domain equal to the host as host-only (measured in Brave,
  // Chrome and Edge 159).
  const hostOnly = registrableDomain(host, rules) === null || !(domain.dotted || entry.hostOnly === false);
  if (!cookieBelongsToHost({ domain: domain.domain, hostOnly: hostOnly }, host, rules)) {
    return { reason: 'foreign-domain' };
  }
  let path = '/';
  if (entry.path !== undefined) {
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      return { reason: 'invalid-path' };
    }
    path = entry.path;
  }
  let sameSite = 'unspecified';
  if (entry.sameSite !== undefined && entry.sameSite !== null) {
    if (typeof entry.sameSite !== 'string' || !SAME_SITE_VALUES.includes(entry.sameSite.toLowerCase())) {
      return { reason: 'invalid-same-site' };
    }
    sameSite = entry.sameSite.toLowerCase();
  }
  let expirationDate;
  if (entry.session !== true && Object.prototype.hasOwnProperty.call(entry, 'expirationDate')) {
    if (typeof entry.expirationDate !== 'number' || !Number.isFinite(entry.expirationDate)) {
      return { reason: 'invalid-expiration' };
    }
    if (entry.expirationDate <= nowSeconds) {
      return { reason: 'expired' };
    }
    expirationDate = entry.expirationDate;
  }
  let partitionKey;
  if (entry.partitionKey !== undefined && entry.partitionKey !== null) {
    const key = entry.partitionKey;
    if (!isPlainObject(key) || key.topLevelSite !== site || (key.hasCrossSiteAncestor !== undefined && typeof key.hasCrossSiteAncestor !== 'boolean')) {
      return { reason: 'invalid-partition' };
    }
    partitionKey = { topLevelSite: key.topLevelSite };
    if (key.hasCrossSiteAncestor !== undefined) {
      partitionKey.hasCrossSiteAncestor = key.hasCrossSiteAncestor;
    }
  }
  return {
    details: makeDetails({
      name: entry.name,
      value: entry.value,
      domain: domain.domain,
      hostOnly: hostOnly,
      path: path,
      secure: entry.secure === true,
      httpOnly: entry.httpOnly === true,
      sameSite: sameSite,
      expirationDate: expirationDate,
      partitionKey: partitionKey,
    }),
  };
}

// One cookies.txt data line (7 tab-separated fields) to { details } or { reason }.
function readNetscapeLine(line, host, rules, nowSeconds) {
  const fields = line.split('\t');
  if (fields.length !== 7) {
    return { reason: 'invalid-line' };
  }
  let rawDomain = fields[0];
  let httpOnly = false;
  if (rawDomain.startsWith('#HttpOnly_')) {
    httpOnly = true;
    rawDomain = rawDomain.slice('#HttpOnly_'.length);
  }
  const name = fields[5];
  const value = fields[6];
  if (name === '' && value === '') {
    return { reason: 'invalid-name' };
  }
  const domain = readDomain(rawDomain);
  if (domain === null) {
    return { reason: 'invalid-domain' };
  }
  if ((fields[1] !== 'TRUE' && fields[1] !== 'FALSE') || (fields[3] !== 'TRUE' && fields[3] !== 'FALSE')) {
    return { reason: 'invalid-flag' };
  }
  // A host without registrable domain (IP address, localhost, a public suffix) has no domain
  // cookies: the browser writes a domain equal to the host as host-only (measured in Brave,
  // Chrome and Edge 159).
  const hostOnly = registrableDomain(host, rules) === null || !(domain.dotted || fields[1] === 'TRUE');
  if (!cookieBelongsToHost({ domain: domain.domain, hostOnly: hostOnly }, host, rules)) {
    return { reason: 'foreign-domain' };
  }
  if (!fields[2].startsWith('/')) {
    return { reason: 'invalid-path' };
  }
  if (!/^[0-9]+$/.test(fields[4])) {
    return { reason: 'invalid-expiration' };
  }
  const expiry = Number(fields[4]);
  if (!Number.isSafeInteger(expiry)) {
    return { reason: 'invalid-expiration' };
  }
  if (expiry !== 0 && expiry <= nowSeconds) {
    return { reason: 'expired' };
  }
  return {
    details: makeDetails({
      name: name,
      value: value,
      domain: domain.domain,
      hostOnly: hostOnly,
      path: fields[2],
      secure: fields[3] === 'TRUE',
      httpOnly: httpOnly,
      sameSite: 'unspecified',
      expirationDate: expiry === 0 ? undefined : expiry,
      partitionKey: undefined,
    }),
  };
}

function isNetscapeData(line) {
  return line !== '' && (!line.startsWith('#') || line.startsWith('#HttpOnly_'));
}

// text: the imported text. host: the page's host. site: siteOf(page URL), the only partition
// an imported cookie may have. nowSeconds: current time in seconds since 1970.
export function parseImport(text, host, rules, nowSeconds, site) {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { error: 'too-large' };
  }
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const cookies = [];
  const skipped = [];
  if (body.trimStart().startsWith('[')) {
    let list;
    try {
      list = JSON.parse(body);
    } catch {
      return { error: 'invalid-json' };
    }
    if (!Array.isArray(list)) {
      return { error: 'invalid-json' };
    }
    if (list.length > MAX_IMPORT_COOKIES) {
      return { error: 'too-many' };
    }
    list.forEach(function (entry, index) {
      const result = readJsonEntry(entry, host, rules, nowSeconds, site);
      if (result.details !== undefined) {
        cookies.push(result.details);
      } else {
        skipped.push({ entry: index + 1, reason: result.reason });
      }
    });
    return { format: 'json', cookies: cookies, skipped: skipped };
  }
  const lines = body.split(/\r?\n/).map(function (line) { return line.trim() === '' ? '' : line; });
  const data = lines.filter(isNetscapeData);
  if (!data.some(function (line) { return line.split('\t').length === 7; })) {
    return { error: 'unknown-format' };
  }
  if (data.length > MAX_IMPORT_COOKIES) {
    return { error: 'too-many' };
  }
  lines.forEach(function (line, index) {
    if (!isNetscapeData(line)) {
      return;
    }
    const result = readNetscapeLine(line, host, rules, nowSeconds);
    if (result.details !== undefined) {
      cookies.push(result.details);
    } else {
      skipped.push({ entry: index + 1, reason: result.reason });
    }
  });
  return { format: 'netscape', cookies: cookies, skipped: skipped };
}
