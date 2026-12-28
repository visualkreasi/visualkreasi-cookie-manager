import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PSL_RULES } from '../src/psl.js';
import { makeRules, isIpAddress, registrableDomain, cookieDomains, siteOf, cookieBelongsToHost, cookieKey } from '../src/domain.js';

const R = makeRules(PSL_RULES);

test('registrableDomain follows the Public Suffix List', function () {
  assert.equal(registrableDomain('app.example.com', R), 'example.com');
  assert.equal(registrableDomain('x.example.go.id', R), 'example.go.id');
  assert.equal(registrableDomain('foo.github.io', R), 'foo.github.io');
  assert.equal(registrableDomain('github.io', R), null);
  assert.equal(registrableDomain('www.ck', R), 'www.ck');
  assert.equal(registrableDomain('a.b.ck', R), 'a.b.ck');
  assert.equal(registrableDomain('app.example.test', R), 'example.test');
  assert.equal(registrableDomain('www.xn--bcher-kva.example', R), 'xn--bcher-kva.example');
  assert.equal(registrableDomain('APP.Example.COM.', R), 'example.com');
});

test('registrableDomain is null for IP addresses, single labels and public suffixes', function () {
  assert.equal(registrableDomain('localhost', R), null);
  assert.equal(registrableDomain('192.168.1.10', R), null);
  assert.equal(registrableDomain('[::1]', R), null);
  assert.equal(registrableDomain('go.id', R), null);
  assert.equal(registrableDomain('com', R), null);
});

test('isIpAddress recognises IPv4 and bracketed IPv6 only', function () {
  assert.equal(isIpAddress('192.168.1.10'), true);
  assert.equal(isIpAddress('[::1]'), true);
  assert.equal(isIpAddress('[2001:db8::1]'), true);
  assert.equal(isIpAddress('1.2.3.example'), false);
  assert.equal(isIpAddress('example.com'), false);
  assert.equal(isIpAddress('999.1.1.1'), false);
});

test('cookieDomains lists the host and its parents down to the registrable domain', function () {
  assert.deepEqual(cookieDomains('a.b.example.com', R), ['a.b.example.com', 'b.example.com', 'example.com']);
  assert.deepEqual(cookieDomains('x.example.go.id', R), ['x.example.go.id', 'example.go.id']);
  assert.deepEqual(cookieDomains('example.com', R), ['example.com']);
  assert.deepEqual(cookieDomains('localhost', R), ['localhost']);
  assert.deepEqual(cookieDomains('go.id', R), ['go.id']);
  assert.deepEqual(cookieDomains('192.168.1.10', R), ['192.168.1.10']);
});

test('siteOf gives scheme and registrable domain', function () {
  assert.equal(siteOf('https://app.example.com:8443/x', R), 'https://example.com');
  assert.equal(siteOf('http://localhost:3000/', R), 'http://localhost');
  assert.equal(siteOf('chrome://settings', R), null);
  assert.equal(siteOf('file:///tmp/a.html', R), null);
  assert.equal(siteOf('not a url', R), null);
});

test('cookieBelongsToHost keeps only cookies the browser sends to the host', function () {
  assert.equal(cookieBelongsToHost({ domain: 'app.example.test', hostOnly: true }, 'app.example.test', R), true);
  assert.equal(cookieBelongsToHost({ domain: '.app.example.test', hostOnly: false }, 'app.example.test', R), true);
  assert.equal(cookieBelongsToHost({ domain: '.example.test', hostOnly: false }, 'app.example.test', R), true);
  assert.equal(cookieBelongsToHost({ domain: 'example.test', hostOnly: true }, 'app.example.test', R), false);
  assert.equal(cookieBelongsToHost({ domain: 'sub.app.example.test', hostOnly: true }, 'app.example.test', R), false);
  assert.equal(cookieBelongsToHost({ domain: '.other.example.test', hostOnly: false }, 'app.example.test', R), false);
  assert.equal(cookieBelongsToHost({ domain: '.ample.test', hostOnly: false }, 'example.test', R), false);
  assert.equal(cookieBelongsToHost({ domain: '.test', hostOnly: false }, 'example.test', R), false);
});

test('cookieKey separates name, domain, path, partition and store', function () {
  const base = { name: 'a', domain: 'x.com', path: '/', storeId: '0' };
  assert.equal(cookieKey(base), 'a|x.com|/||0');
  assert.equal(cookieKey(Object.assign({}, base, { partitionKey: { topLevelSite: 'https://y.com' } })), 'a|x.com|/|https://y.com|0');
  assert.notEqual(cookieKey(base), cookieKey(Object.assign({}, base, { path: '/a' })));
  assert.notEqual(cookieKey(base), cookieKey(Object.assign({}, base, { storeId: '1' })));
});
