// Text formats for copying and exporting cookies. Pure functions, no browser APIs.

// JSON array of cookies with the chrome.cookies.Cookie fields in a fixed order. storeId is left
// out: it only means something inside one browser profile.
export function toJson(cookies) {
  const list = cookies.map(function (cookie) {
    const entry = {
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      hostOnly: cookie.hostOnly,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      session: cookie.session,
    };
    if (cookie.session !== true) {
      entry.expirationDate = cookie.expirationDate;
    }
    if (cookie.partitionKey !== undefined && cookie.partitionKey !== null) {
      entry.partitionKey = cookie.partitionKey;
    }
    return entry;
  });
  return JSON.stringify(list, null, 2) + '\n';
}

// Netscape cookies.txt (curl, wget). The format has no field for a partition, so partitioned
// cookies are left out and counted.
export function toNetscape(cookies) {
  let text = '# Netscape HTTP Cookie File\n';
  let excludedPartitioned = 0;
  for (const cookie of cookies) {
    if (cookie.partitionKey !== undefined && cookie.partitionKey !== null) {
      excludedPartitioned += 1;
      continue;
    }
    const bare = cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain;
    const domain = cookie.hostOnly === true ? bare : '.' + bare;
    const expiry = cookie.session === true ? 0 : Math.floor(cookie.expirationDate);
    text += (cookie.httpOnly === true ? '#HttpOnly_' : '') + domain + '\t'
      + (cookie.hostOnly === true ? 'FALSE' : 'TRUE') + '\t'
      + cookie.path + '\t'
      + (cookie.secure === true ? 'TRUE' : 'FALSE') + '\t'
      + expiry + '\t'
      + cookie.name + '\t'
      + cookie.value + '\n';
  }
  return { text: text, excludedPartitioned: excludedPartitioned };
}

// Value of a Cookie request header: longer paths first, then by name. This order is not checked
// against the order the browser itself sends.
export function toHeader(cookies) {
  const sorted = cookies.slice().sort(function (a, b) {
    if (a.path.length !== b.path.length) {
      return b.path.length - a.path.length;
    }
    if (a.name < b.name) {
      return -1;
    }
    if (a.name > b.name) {
      return 1;
    }
    return 0;
  });
  return sorted.map(function (cookie) { return cookie.name + '=' + cookie.value; }).join('; ');
}

function twoDigits(number) {
  return number < 10 ? '0' + number : String(number);
}

// cookies-<host>-<yyyymmdd-hhmmss>.<extension>, local time. ":" becomes "_" and brackets are
// removed, because file systems refuse or mangle them (IPv6 hosts).
export function exportFileName(host, date, extension) {
  const safeHost = host.split(':').join('_').split('[').join('').split(']').join('');
  const stamp = String(date.getFullYear()) + twoDigits(date.getMonth() + 1) + twoDigits(date.getDate())
    + '-' + twoDigits(date.getHours()) + twoDigits(date.getMinutes()) + twoDigits(date.getSeconds());
  return 'cookies-' + safeHost + '-' + stamp + '.' + extension;
}
