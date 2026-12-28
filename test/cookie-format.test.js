import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toJson, toNetscape, toHeader, exportFileName } from '../src/cookie-format.js';

const hostOnly = { name: 'sid', value: 'abc', domain: 'app.example.com', hostOnly: true, path: '/', secure: true, httpOnly: true, sameSite: 'lax', session: true, storeId: '0' };
const domainCookie = { name: 'pref', value: 'x=1', domain: '.example.com', hostOnly: false, path: '/a', secure: false, httpOnly: false, sameSite: 'unspecified', session: false, expirationDate: 1893456000.5, storeId: '0' };
const partitioned = { name: 'p', value: '1', domain: 'app.example.com', hostOnly: true, path: '/', secure: true, httpOnly: false, sameSite: 'no_restriction', session: true, partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false }, storeId: '0' };

test('toJson writes the cookie fields in a fixed order, without storeId', function () {
  assert.equal(toJson([hostOnly, domainCookie]), '[\n'
    + '  {\n    "name": "sid",\n    "value": "abc",\n    "domain": "app.example.com",\n    "hostOnly": true,\n    "path": "/",\n    "secure": true,\n    "httpOnly": true,\n    "sameSite": "lax",\n    "session": true\n  },\n'
    + '  {\n    "name": "pref",\n    "value": "x=1",\n    "domain": ".example.com",\n    "hostOnly": false,\n    "path": "/a",\n    "secure": false,\n    "httpOnly": false,\n    "sameSite": "unspecified",\n    "session": false,\n    "expirationDate": 1893456000.5\n  }\n'
    + ']\n');
});

test('toJson keeps the partition key', function () {
  const parsed = JSON.parse(toJson([partitioned]));
  assert.deepEqual(parsed[0].partitionKey, { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false });
});

test('toNetscape writes the cookies.txt line format', function () {
  const httpOnlyDomain = Object.assign({}, domainCookie, { name: 'sid', value: 'abc', path: '/', secure: true, httpOnly: true, expirationDate: 1893456000 });
  const result = toNetscape([httpOnlyDomain, hostOnly]);
  assert.equal(result.text, '# Netscape HTTP Cookie File\n'
    + '#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\tabc\n'
    + '#HttpOnly_app.example.com\tFALSE\t/\tTRUE\t0\tsid\tabc\n');
  assert.equal(result.excludedPartitioned, 0);
});

test('toNetscape floors the expiry and leaves partitioned cookies out', function () {
  const result = toNetscape([domainCookie, partitioned]);
  assert.equal(result.text, '# Netscape HTTP Cookie File\n.example.com\tTRUE\t/a\tFALSE\t1893456000\tpref\tx=1\n');
  assert.equal(result.excludedPartitioned, 1);
});

test('toHeader orders by path length, then name', function () {
  const c = function (name, path) { return { name: name, value: name + 'v', path: path }; };
  assert.equal(toHeader([c('z', '/'), c('b', '/a'), c('a', '/a'), c('y', '/a/b')]), 'y=yv; a=av; b=bv; z=zv');
  assert.equal(toHeader([]), '');
});

test('exportFileName uses host and local time', function () {
  assert.equal(exportFileName('app.example.com', new Date(2026, 11, 28, 9, 5, 7), 'json'), 'cookies-app.example.com-20261228-090507.json');
  assert.equal(exportFileName('[::1]', new Date(2026, 0, 2, 23, 59, 0), 'txt'), 'cookies-__1-20260102-235900.txt');
});
