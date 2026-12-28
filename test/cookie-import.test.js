import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PSL_RULES } from '../src/psl.js';
import { makeRules } from '../src/domain.js';
import { parseImport } from '../src/cookie-import.js';
import { toJson, toNetscape } from '../src/cookie-format.js';

const R = makeRules(PSL_RULES);
const HOST = 'app.example.com';
const SITE = 'https://example.com';
const NOW = 1800000000;
const FUTURE = 1900000000;

function one(entry) {
  return parseImport(JSON.stringify([entry]), HOST, R, NOW, SITE);
}
function base(extra) {
  return Object.assign({ name: 'a', value: '1', domain: 'app.example.com', path: '/', secure: false, httpOnly: false, sameSite: 'lax', session: true }, extra);
}
const HOST_ONLY_RESULT = { name: 'a', value: '1', hostOnly: true, path: '/', secure: false, httpOnly: false, sameSite: 'lax' };

test('a valid host-only session cookie', function () {
  assert.deepEqual(one(base({})), { format: 'json', cookies: [HOST_ONLY_RESULT], skipped: [] });
});

test('sameSite: any letter case, null or missing is unspecified, others skipped', function () {
  assert.equal(one(base({ sameSite: 'LAX' })).cookies[0].sameSite, 'lax');
  assert.equal(one(base({ sameSite: 'No_Restriction' })).cookies[0].sameSite, 'no_restriction');
  assert.equal(one(base({ sameSite: 'strict' })).cookies[0].sameSite, 'strict');
  assert.equal(one(base({ sameSite: null })).cookies[0].sameSite, 'unspecified');
  const missing = base({});
  delete missing.sameSite;
  assert.equal(one(missing).cookies[0].sameSite, 'unspecified');
  assert.deepEqual(one(base({ sameSite: 'none' })).skipped, [{ entry: 1, reason: 'invalid-same-site' }]);
  assert.deepEqual(one(base({ sameSite: 3 })).skipped, [{ entry: 1, reason: 'invalid-same-site' }]);
});

test('domain: leading dot or hostOnly false is a domain cookie, otherwise host-only', function () {
  const dotted = one(base({ domain: '.example.com' })).cookies[0];
  assert.equal(dotted.domain, 'example.com');
  assert.equal(dotted.hostOnly, false);
  const flagged = one(base({ domain: 'example.com', hostOnly: false })).cookies[0];
  assert.equal(flagged.domain, 'example.com');
  assert.equal(flagged.hostOnly, false);
  const plain = one(base({ domain: 'APP.example.com' })).cookies[0];
  assert.equal(plain.hostOnly, true);
  assert.equal('domain' in plain, false);
  assert.deepEqual(one(base({ domain: '' })).skipped, [{ entry: 1, reason: 'invalid-domain' }]);
  assert.deepEqual(one(base({ domain: 7 })).skipped, [{ entry: 1, reason: 'invalid-domain' }]);
});

test('domain: other sites and public suffixes are foreign', function () {
  assert.deepEqual(one(base({ domain: 'evil.com' })).skipped, [{ entry: 1, reason: 'foreign-domain' }]);
  assert.deepEqual(one(base({ domain: '.com' })).skipped, [{ entry: 1, reason: 'foreign-domain' }]);
  assert.deepEqual(one(base({ domain: 'example.com' })).skipped, [{ entry: 1, reason: 'foreign-domain' }]);
  assert.deepEqual(one(base({ domain: 'sub.app.example.com' })).skipped, [{ entry: 1, reason: 'foreign-domain' }]);
});

test('path: missing is "/", must start with "/"', function () {
  const missing = base({});
  delete missing.path;
  assert.equal(one(missing).cookies[0].path, '/');
  assert.deepEqual(one(base({ path: 'a' })).skipped, [{ entry: 1, reason: 'invalid-path' }]);
  assert.deepEqual(one(base({ path: 1 })).skipped, [{ entry: 1, reason: 'invalid-path' }]);
});

test('expiry: session true or missing expirationDate is a session cookie', function () {
  const session = one(base({ session: true, expirationDate: FUTURE })).cookies[0];
  assert.equal('expirationDate' in session, false);
  const noDate = base({});
  delete noDate.session;
  assert.equal('expirationDate' in one(noDate).cookies[0], false);
  assert.equal(one(base({ session: false, expirationDate: FUTURE })).cookies[0].expirationDate, FUTURE);
});

test('expiry: must be a finite number in the future', function () {
  assert.deepEqual(one(base({ session: false, expirationDate: '1' })).skipped, [{ entry: 1, reason: 'invalid-expiration' }]);
  assert.deepEqual(one(base({ session: false, expirationDate: null })).skipped, [{ entry: 1, reason: 'invalid-expiration' }]);
  assert.deepEqual(one(base({ session: false, expirationDate: 1700000000 })).skipped, [{ entry: 1, reason: 'expired' }]);
  assert.deepEqual(one(base({ session: false, expirationDate: NOW })).skipped, [{ entry: 1, reason: 'expired' }]);
});

test('flags: missing is false, non-boolean skips the entry', function () {
  const missing = base({});
  delete missing.secure;
  delete missing.httpOnly;
  const result = one(missing).cookies[0];
  assert.equal(result.secure, false);
  assert.equal(result.httpOnly, false);
  assert.deepEqual(one(base({ secure: 'true' })).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
  assert.deepEqual(one(base({ httpOnly: 1 })).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
  assert.deepEqual(one(base({ hostOnly: 'no' })).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
  assert.deepEqual(one(base({ session: 'yes' })).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
});

test('name and value must be strings', function () {
  assert.deepEqual(one(base({ name: 5 })).skipped, [{ entry: 1, reason: 'invalid-name' }]);
  assert.deepEqual(one(base({ name: '', value: '' })).skipped, [{ entry: 1, reason: 'invalid-name' }]);
  assert.deepEqual(one(base({ value: null })).skipped, [{ entry: 1, reason: 'invalid-value' }]);
  assert.equal(one(base({ name: '', value: 'x' })).cookies.length, 1);
});

test('unknown fields such as storeId and id are ignored', function () {
  assert.deepEqual(one(base({ storeId: '1', id: 9, extra: { a: 1 } })).cookies, [HOST_ONLY_RESULT]);
});

test('partitionKey: must be of the page site', function () {
  const ok = one(base({ secure: true, partitionKey: { topLevelSite: SITE, hasCrossSiteAncestor: false } })).cookies[0];
  assert.deepEqual(ok.partitionKey, { topLevelSite: SITE, hasCrossSiteAncestor: false });
  assert.deepEqual(one(base({ partitionKey: { topLevelSite: 'https://other.com' } })).skipped, [{ entry: 1, reason: 'invalid-partition' }]);
  assert.deepEqual(one(base({ partitionKey: 'x' })).skipped, [{ entry: 1, reason: 'invalid-partition' }]);
  assert.deepEqual(one(base({ partitionKey: { topLevelSite: SITE, hasCrossSiteAncestor: 'no' } })).skipped, [{ entry: 1, reason: 'invalid-partition' }]);
  assert.equal('partitionKey' in one(base({ partitionKey: null })).cookies[0], false);
});

test('entry numbers count every array element; non-objects are invalid lines', function () {
  const result = parseImport(JSON.stringify([base({}), 'x', base({ domain: 'evil.com' }), base({ name: 'b' })]), HOST, R, NOW, SITE);
  assert.equal(result.cookies.length, 2);
  assert.deepEqual(result.skipped, [{ entry: 2, reason: 'invalid-line' }, { entry: 3, reason: 'foreign-domain' }]);
});

test('whole-text errors', function () {
  assert.deepEqual(parseImport('x'.repeat(1048577), HOST, R, NOW, SITE), { error: 'too-large' });
  assert.deepEqual(parseImport('é'.repeat(524289), HOST, R, NOW, SITE), { error: 'too-large' });
  assert.deepEqual(parseImport(JSON.stringify(Array.from({ length: 1001 }, function () { return base({}); })), HOST, R, NOW, SITE), { error: 'too-many' });
  assert.equal(parseImport(JSON.stringify(Array.from({ length: 1000 }, function () { return base({}); })), HOST, R, NOW, SITE).cookies.length, 1000);
  assert.deepEqual(parseImport('[', HOST, R, NOW, SITE), { error: 'invalid-json' });
  assert.deepEqual(parseImport('{}', HOST, R, NOW, SITE), { error: 'unknown-format' });
  assert.deepEqual(parseImport('hello', HOST, R, NOW, SITE), { error: 'unknown-format' });
  assert.deepEqual(parseImport('', HOST, R, NOW, SITE), { error: 'unknown-format' });
});

const TXT = '# Netscape HTTP Cookie File\n'
  + '#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\tabc\n'
  + 'app.example.com\tFALSE\t/x\tFALSE\t0\tplain\tv\n'
  + 'app.example.com\tFALSE\t/\tFALSE\n'
  + 'evil.com\tFALSE\t/\tFALSE\t0\tbad\tv\n';

test('cookies.txt lines, numbered by line', function () {
  const result = parseImport(TXT, HOST, R, NOW, SITE);
  assert.equal(result.format, 'netscape');
  assert.deepEqual(result.cookies, [
    { name: 'sid', value: 'abc', domain: 'example.com', hostOnly: false, path: '/', secure: true, httpOnly: true, sameSite: 'unspecified', expirationDate: 1893456000 },
    { name: 'plain', value: 'v', hostOnly: true, path: '/x', secure: false, httpOnly: false, sameSite: 'unspecified' },
  ]);
  assert.deepEqual(result.skipped, [{ entry: 4, reason: 'invalid-line' }, { entry: 5, reason: 'foreign-domain' }]);
});

test('cookies.txt flags and expiry must be valid', function () {
  const line = function (fields) { return parseImport(fields.join('\t') + '\n', HOST, R, NOW, SITE); };
  assert.deepEqual(line(['app.example.com', 'yes', '/', 'FALSE', '0', 'a', 'v']).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
  assert.deepEqual(line(['app.example.com', 'FALSE', '/', 'no', '0', 'a', 'v']).skipped, [{ entry: 1, reason: 'invalid-flag' }]);
  assert.deepEqual(line(['app.example.com', 'FALSE', '/', 'FALSE', '-1', 'a', 'v']).skipped, [{ entry: 1, reason: 'invalid-expiration' }]);
  assert.deepEqual(line(['app.example.com', 'FALSE', '/', 'FALSE', '1700000000', 'a', 'v']).skipped, [{ entry: 1, reason: 'expired' }]);
  assert.equal(line(['example.com', 'TRUE', '/', 'FALSE', '0', 'a', 'v']).cookies[0].hostOnly, false);
});

test('BOM, CRLF, blank lines and comments change nothing', function () {
  const clean = parseImport(TXT, HOST, R, NOW, SITE);
  const messy = '﻿# comment\r\n\r\n' + TXT.split('\n').join('\r\n') + '\r\n\r\n\r\n';
  const result = parseImport(messy, HOST, R, NOW, SITE);
  assert.deepEqual(result.cookies, clean.cookies);
  assert.deepEqual(result.skipped.map(function (s) { return s.reason; }), clean.skipped.map(function (s) { return s.reason; }));
  const json = parseImport('﻿  \r\n' + JSON.stringify([base({})]), HOST, R, NOW, SITE);
  assert.deepEqual(json.cookies, [HOST_ONLY_RESULT]);
});

test('round trip through toJson and toNetscape', function () {
  const list = [
    { name: 'sid', value: 'abc', domain: 'app.example.com', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'strict', session: true, storeId: '0' },
    { name: 'pref', value: 'x=1', domain: '.example.com', hostOnly: false, path: '/a', secure: false, httpOnly: false, sameSite: 'unspecified', session: false, expirationDate: 1893456000.25, storeId: '0' },
  ];
  assert.deepEqual(parseImport(toJson(list), HOST, R, NOW, SITE).cookies, [
    { name: 'sid', value: 'abc', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'strict' },
    { name: 'pref', value: 'x=1', domain: 'example.com', hostOnly: false, path: '/a', secure: false, httpOnly: false, sameSite: 'unspecified', expirationDate: 1893456000.25 },
  ]);
  assert.deepEqual(parseImport(toNetscape(list).text, HOST, R, NOW, SITE).cookies, [
    { name: 'sid', value: 'abc', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'unspecified' },
    { name: 'pref', value: 'x=1', domain: 'example.com', hostOnly: false, path: '/a', secure: false, httpOnly: false, sameSite: 'unspecified', expirationDate: 1893456000 },
  ]);
});

// Measured in Brave, Chrome and Edge 159 (probe/probe-review.mjs): cookies.set with domain equal
// to a host that has no registrable domain writes a host-only cookie.
test('a host without registrable domain: a domain entry for the host is imported as host-only', function () {
  for (const host of ['localhost', '127.0.0.1']) {
    for (const domain of [host, '.' + host]) {
      const entry = base({ domain: domain, hostOnly: false });
      const result = parseImport(JSON.stringify([entry]), host, R, NOW, 'http://' + host);
      assert.deepEqual(result.skipped, [], host + ' ' + domain);
      assert.equal(result.cookies[0].hostOnly, true, host + ' ' + domain);
      assert.equal(result.cookies[0].domain, undefined, host + ' ' + domain);
    }
  }
});
