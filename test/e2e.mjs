// End-to-end test in a headless Chromium-based browser over CDP, no dependencies.
// Run: node test/e2e.mjs <browser-path> [source-dir]
//   e.g. node test/e2e.mjs "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
// source-dir defaults to src (another folder is used to prove the checks catch broken code).
//
// The browser's permission dialog cannot be clicked by a test, so most checks use a copy of
// the extension whose manifest already grants the host permissions that "Grant access" asks
// for on app.example.test (`*://app.example.test/*`, `*://example.test/*`). Other copies:
// - no-access: src plus the "tabs" permission and no host permission. In the toolbar popup
//   the click grants activeTab, which lets the popup read the tab's address; a page opened by
//   the test gets no click, so this copy reads the address through "tabs" instead. "tabs"
//   gives no cookie access. The test also uses this copy to find tab ids;
// - no-tab-access: src without "activeTab" (and without "tabs"), to measure that the tab
//   address is not readable without them;
// - shared: grants app.example.test, example.test and other.example.test, to check the
//   warning that removing access also removes it from other sites.
// The manager is opened as popup.html?tab=<id> in a tab of its own, the same page the toolbar
// popup shows.
import { spawn, spawnSync } from 'node:child_process';
import { createServer as createSecureServer } from 'node:https';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const BROWSER = process.argv[2];
if (!BROWSER) {
  console.error('usage: node test/e2e.mjs <browser-path> [source-dir]');
  process.exit(2);
}
const SOURCE = process.argv[3] === undefined ? resolve('src') : resolve(process.argv[3]);
const work = mkdtempSync(join(tmpdir(), 'vk-cookie-manager-e2e-'));
const downloads = join(work, 'downloads');
// Expected copy and export texts are made with the formatting module of the source under test
// (unit-tested on its own in test/cookie-format.test.js) from cookies read with the raw API.
const format = await import(pathToFileURL(join(SOURCE, 'cookie-format.js')).href);

function makeCopy(name, change) {
  const dir = join(work, name);
  cpSync(SOURCE, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  // Only the "real" copy keeps the keyboard shortcut: the first extension loaded with a
  // suggested key gets it, so every copy keeping it would open the wrong popup.
  if (name !== 'real') {
    delete manifest.commands;
  }
  change(manifest);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}
const copies = {
  test: makeCopy('test', function (m) { m.host_permissions = ['*://app.example.test/*', '*://example.test/*']; }),
  noAccess: makeCopy('no-access', function (m) { m.permissions = m.permissions.concat(['tabs']); }),
  noTabAccess: makeCopy('no-tab-access', function (m) { m.permissions = m.permissions.filter(function (p) { return p !== 'activeTab'; }); }),
  shared: makeCopy('shared', function (m) { m.host_permissions = ['*://app.example.test/*', '*://example.test/*', '*://other.example.test/*']; }),
  // src exactly as it is: opened through the real toolbar popup with the keyboard shortcut.
  real: makeCopy('real', function () {}),
  // Headless Brave ignores --lang, so Indonesian is tested with a copy that has only _locales/id.
  // For the incognito phase: host permissions plus "tabs" (to find tab ids), allowed in incognito.
  incognito: makeCopy('incognito', function (m) { m.host_permissions = ['*://app.example.test/*', '*://example.test/*']; m.permissions = m.permissions.concat(['tabs']); }),
  // For the no-store message: a test-only script runs before popup.js and makes
  // getAllCookieStores answer [], the answer the browser gives for a tab of a separate browser
  // context that chrome.tabs.query lists (measured in Brave 159, probe/probe-incognito3.mjs).
  // Host permission for 127.0.0.1, a host without registrable domain.
  ip: makeCopy('ip', function (m) { m.host_permissions = ['*://127.0.0.1/*']; }),
  noStore: makeCopy('no-store', function (m) { m.host_permissions = ['*://app.example.test/*', '*://example.test/*']; }),
  indonesian: makeCopy('indonesian', function (m) { m.default_locale = 'id'; m.host_permissions = ['*://app.example.test/*', '*://example.test/*']; }),
};

rmSync(join(copies.indonesian, '_locales', 'en'), { recursive: true, force: true });
writeFileSync(join(copies.noStore, 'test-no-store.js'), 'chrome.cookies.getAllCookieStores = function () { return Promise.resolve([]); };\n');
{
  const page = join(copies.noStore, 'popup.html');
  const html = readFileSync(page, 'utf8');
  const tag = '<script type="module" src="popup.js"></script>';
  if (html.split(tag).length !== 2) {
    throw new Error('popup.html: the popup.js script tag is not there exactly once');
  }
  writeFileSync(page, html.replace(tag, '<script src="test-no-store.js"></script>\n  ' + tag));
}

// ---- Test web server (HTTPS for every *.test host, one certificate) ----
// chromewebstore.google.com is mapped to the local server too: the manager must refuse it.
const HOSTS = ['example.test', 'app.example.test', 'sub.app.example.test', 'other.example.test', 'third.test', 'chromewebstore.google.com'];
const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(work, 'key.pem'), '-out', join(work, 'cert.pem'), '-days', '1', '-subj', '/CN=example.test', '-addext', 'subjectAltName=' + HOSTS.map(function (h) { return 'DNS:' + h; }).join(',')], { encoding: 'utf8' });
if (made.status !== 0) {
  throw new Error('openssl failed: ' + made.stderr);
}
let requests = [];
// Cookies the server sets on the first page load of each host. app.example.test is the site
// under test; the others must never appear in its list.
const COOKIES = {
  'example.test': ['parentonly=1; Secure; Path=/'],
  'app.example.test': [
    'hostonly=1; Path=/',
    'parent=1; Domain=example.test; Path=/',
    'deep=1; Path=/admin',
    'appdomain=1; Domain=app.example.test; Path=/',
    'http_only=secret; HttpOnly; Path=/',
    'dup=root; Path=/',
    'dup=admin; Path=/admin',
    'dup=parent; Domain=example.test; Path=/',
    'selfpart=1; Secure; SameSite=None; Partitioned; Path=/',
  ],
  'sub.app.example.test': ['subonly=1; Secure; Path=/'],
  'other.example.test': ['otheronly=1; Secure; Path=/'],
  'third.test': [],
};
// A cookie value with HTML, quotes and an emoji, 4,000 characters long in total with padding.
// The page sets it with document.cookie (a header cannot carry the emoji).
const XSS_VALUE = '<img src=x onerror=alert(1)>"\'\u{1F600}' + 'a'.repeat(4000 - 32);
const cookiesSent = new Set();
let xssSent = false;
const secure = createSecureServer({ key: readFileSync(join(work, 'key.pem')), cert: readFileSync(join(work, 'cert.pem')) }, function (request, response) {
  const host = request.headers.host.split(':')[0];
  requests.push(host + request.url);
  const path = request.url.split('?')[0];
  const headers = { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' };
  if (path === '/embedded' && host === 'app.example.test') {
    headers['set-cookie'] = ['crosspart=1; Secure; SameSite=None; Partitioned; Path=/'];
    response.writeHead(200, headers);
    response.end('<!doctype html><title>embedded</title>embedded');
    return;
  }
  if (path === '/frame') {
    headers['set-cookie'] = ['thirdpart=1; Secure; SameSite=None; Partitioned; Path=/'];
    response.writeHead(200, headers);
    response.end('<!doctype html><title>frame</title>frame');
    return;
  }
  // Only the first page of each host sets its cookies, so a later visit (the test navigates
  // back) does not bring back cookies a check deleted or moved.
  if ((path === '/' || path === '/admin') && !cookiesSent.has(host)) {
    cookiesSent.add(host);
    headers['set-cookie'] = COOKIES[host] || [];
  }
  response.writeHead(200, headers);
  let body = '<!doctype html><title>' + host + '</title><body>' + host;
  if (host === 'third.test') {
    body += '<iframe src="https://app.example.test:' + PORT + '/embedded"></iframe>';
  }
  if (host === 'app.example.test') {
    body += '<iframe src="https://third.test:' + PORT + '/frame"></iframe>'
      + (xssSent ? '' : '<script>document.cookie = "xss=" + ' + JSON.stringify(XSS_VALUE) + ' + "; path=/";</script>');
    xssSent = true;
  }
  response.end(body + '</body>');
});
await new Promise(function (done) { secure.listen(0, '127.0.0.1', done); });
const PORT = secure.address().port;
const site = function (host, path) { return 'https://' + host + ':' + PORT + (path === undefined ? '/' : path); };
const FILE_URL = 'file://' + join(work, 'file-page.html');
writeFileSync(join(work, 'file-page.html'), '<!doctype html><title>file</title>');

// ---- Browser and CDP over a pipe ----
let browser = null;
const sleep = function (ms) { return new Promise(function (done) { setTimeout(done, ms); }); };

async function startBrowser(profile, extraArgs, names, incognito) {
  browser = spawn(BROWSER, [
    '--headless=new', '--user-data-dir=' + join(work, profile), '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--window-size=1280,800',
    '--host-resolver-rules=MAP *.test 127.0.0.1, MAP chromewebstore.google.com 127.0.0.1', '--ignore-certificate-errors',
  ].concat(extraArgs, ['about:blank']), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { LANGUAGE: 'en_US', LANG: 'en_US.UTF-8' }) });
  let id = 0;
  let pending = Buffer.alloc(0);
  const waiting = new Map();
  browser.stdio[4].on('data', function (chunk) {
    pending = Buffer.concat([pending, chunk]);
    let end = pending.indexOf(0);
    while (end !== -1) {
      const data = JSON.parse(pending.subarray(0, end).toString('utf8'));
      pending = pending.subarray(end + 1);
      if (data.id && waiting.has(data.id)) {
        waiting.get(data.id)(data);
        waiting.delete(data.id);
      }
      end = pending.indexOf(0);
    }
  });
  const send = function (method, params, sessionId) {
    return new Promise(function (done) {
      id += 1;
      waiting.set(id, done);
      browser.stdio[3].write(JSON.stringify({ id: id, method: method, params: params || {}, sessionId: sessionId }) + '\0');
    });
  };
  const version = await Promise.race([send('Browser.getVersion'), sleep(15000).then(function () { return null; })]);
  if (version === null || version.error) {
    throw new Error('browser did not start');
  }
  const ids = {};
  for (const name of names) {
    const loaded = await send('Extensions.loadUnpacked', { path: copies[name], enableInIncognito: incognito });
    if (loaded.error) {
      throw new Error('Extensions.loadUnpacked failed for ' + name + ': ' + loaded.error.message);
    }
    ids[name] = loaded.result.id;
  }
  return { send: send, product: version.result.product, ids: ids };
}

async function stopBrowser() {
  if (browser === null) {
    return;
  }
  const running = browser;
  browser = null;
  running.kill('SIGTERM');
  await new Promise(function (done) { running.once('exit', done); setTimeout(done, 5000); });
}

async function evaluate(cdp, session, expression) {
  const reply = await cdp.send('Runtime.evaluate', { expression: expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
  if (reply.error) {
    throw new Error(reply.error.message);
  }
  if (reply.result.exceptionDetails) {
    throw new Error(reply.result.exceptionDetails.exception?.description || 'evaluation error');
  }
  return reply.result.result.value;
}

async function waitFor(cdp, session, expression, what, tries) {
  for (let i = 0; i < (tries || 100); i++) {
    const value = await evaluate(cdp, session, expression).catch(function () { return false; });
    if (value) {
      return value;
    }
    await sleep(50);
  }
  throw new Error('timed out waiting for ' + what);
}

async function openPage(cdp, address) {
  const targetId = (await cdp.send('Target.createTarget', { url: address })).result.targetId;
  const session = (await cdp.send('Target.attachToTarget', { targetId: targetId, flatten: true })).result.sessionId;
  await waitFor(cdp, session, 'location.href === ' + JSON.stringify(address) + " && document.readyState === 'complete'", 'page ' + address, 200);
  return { targetId: targetId, session: session };
}

let helper = null;
// Browser tab id of the page with this address, found through the no-access copy (it has "tabs").
async function tabIdOf(cdp, address) {
  return waitFor(cdp, helper.session, '(async () => { const t = (await chrome.tabs.query({})).find(t => t.url === ' + JSON.stringify(address) + '); return t ? t.id : 0; })()', 'tab id of ' + address);
}

// Opens popup.html?tab=<id of the page> of one copy and waits until it shows a state.
async function openManager(cdp, copy, page) {
  const id = await tabIdOf(cdp, page.address);
  const address = 'chrome-extension://' + cdp.ids[copy] + '/popup.html?tab=' + id;
  const targetId = (await cdp.send('Target.createTarget', { url: address })).result.targetId;
  const session = (await cdp.send('Target.attachToTarget', { targetId: targetId, flatten: true })).result.sessionId;
  await waitFor(cdp, session, "document.body && document.body.dataset.state && document.body.dataset.state !== 'loading'", 'manager state');
  return { targetId: targetId, session: session, address: address };
}

async function closeTarget(cdp, target) {
  await cdp.send('Target.closeTarget', { targetId: target.targetId });
}

// ---- Checks ----
const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push('PASS');
    console.log('PASS ' + name);
  } catch (error) {
    results.push('FAIL');
    console.log('FAIL ' + name + ': ' + String(error && error.message ? error.message : error).split('\n')[0]);
  }
}
function notApplicable(name, reason) {
  console.log('N/A ' + name + ' (' + reason + ')');
}

const visibleText = function (selector) {
  return '(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); return el && el.getClientRects().length > 0 ? el.textContent.trim() : null; })()';
};
const visibleList = function (selector) {
  return 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).filter(el => el.getClientRects().length > 0).map(el => el.textContent.trim())';
};

let exitCode = 0;
try {
  const cdp = await startBrowser('profile', [], Object.keys(copies).filter(function (name) { return name !== 'incognito'; }), false);
  console.log('browser: ' + cdp.product);
  helper = await openPage(cdp, 'chrome-extension://' + cdp.ids.noAccess + '/popup.html?tab=0');
  const app = Object.assign(await openPage(cdp, site('app.example.test')), { address: site('app.example.test') });

  // ---- Access ----
  await check('no access: the extension asks for access and names exactly the domains it asks for', async function () {
    const manager = await openManager(cdp, 'noAccess', app);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'no-access');
    assert.deepEqual(await evaluate(cdp, manager.session, visibleList('#grant-domains li')), ['app.example.test', 'example.test']);
    assert.equal(await evaluate(cdp, manager.session, visibleText('#host')), 'app.example.test');
    await closeTarget(cdp, manager);
  });

  await check('no access: the grant request is accepted by the manifest (no "not specified in the manifest" error)', async function () {
    const manager = await openManager(cdp, 'noAccess', app);
    const outcome = await evaluate(cdp, manager.session, "(async () => { const p = chrome.permissions.request({ origins: ['*://app.example.test/*', '*://example.test/*'] }).then(v => 'resolved ' + v, e => 'rejected ' + e.message); return Promise.race([p, new Promise(r => setTimeout(() => r('pending'), 1500))]); })()");
    assert.ok(!outcome.startsWith('rejected'), outcome);
    const control = await evaluate(cdp, manager.session, "chrome.permissions.request({ origins: ['ftp://app.example.test/*'] }).then(v => 'resolved ' + v, e => 'rejected ' + e.message)");
    assert.ok(control.startsWith('rejected'), 'control: a pattern outside the manifest is refused, got ' + control);
    await closeTarget(cdp, manager);
  });

  await check('access: with the host permissions granted the manager is ready', async function () {
    const manager = await openManager(cdp, 'test', app);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'ready');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#host')), 'app.example.test');
    await closeTarget(cdp, manager);
  });

  await check('unsupported: a browser page cannot be managed', async function () {
    // Edge shows chrome://version/ as edge://version/, so the address is read from the target.
    const targetId = (await cdp.send('Target.createTarget', { url: 'chrome://version/' })).result.targetId;
    let address = '';
    for (let i = 0; i < 100 && address === ''; i++) {
      const info = (await cdp.send('Target.getTargets')).result.targetInfos.find(function (t) { return t.targetId === targetId; });
      if (info !== undefined && /^(chrome|edge|brave):\/\/version\/$/.test(info.url) && info.title !== '') {
        address = info.url;
      } else {
        await sleep(50);
      }
    }
    assert.ok(address !== '', 'version page loaded');
    const page = { targetId: targetId, address: address };
    const manager = await openManager(cdp, 'noAccess', page);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#unsupported-text')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("unsupportedScheme")'));
    await closeTarget(cdp, manager);
    await closeTarget(cdp, page);
  });

  await check('unsupported: a file page cannot be managed', async function () {
    const page = Object.assign(await openPage(cdp, FILE_URL), { address: FILE_URL });
    const manager = await openManager(cdp, 'noAccess', page);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#unsupported-text')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("unsupportedScheme")'));
    await closeTarget(cdp, manager);
    await closeTarget(cdp, page);
  });

  await check('unsupported: the extension store is not managed', async function () {
    const address = site('chromewebstore.google.com');
    const targetId = (await cdp.send('Target.createTarget', { url: address })).result.targetId;
    await sleep(1500);
    const manager = await openManager(cdp, 'noAccess', { address: address });
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#unsupported-text')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("unsupportedStore")'));
    await closeTarget(cdp, manager);
    await closeTarget(cdp, { targetId: targetId });
  });

  // Measured in Brave, Chrome and Edge 159 (probe/probe-review.mjs): a domain equal to such a
  // host is written as host-only, so the editor offers no domain option there.
  await check('edit: on a host without registrable domain the editor offers only Host-only', async function () {
    const address = 'https://127.0.0.1:' + PORT + '/';
    const page = await openPage(cdp, address);
    const manager = await openManager(cdp, 'ip', { address: address });
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'ready');
    await evaluate(cdp, manager.session, "document.getElementById('add').click()");
    await waitFor(cdp, manager.session, "!document.getElementById('editor').hidden", 'editor');
    assert.deepEqual(await evaluate(cdp, manager.session, "Array.from(document.getElementById('f-domain').options).map(o => o.value)"), ['']);
    await closeTarget(cdp, manager);
    await closeTarget(cdp, page);
  });

  await check('unsupported: a tab that no cookie store lists gets its own message', async function () {
    const manager = await openManager(cdp, 'noStore', app);
    assert.equal(await evaluate(cdp, manager.session, 'chrome.cookies.getAllCookieStores().then(s => s.length)'), 0, 'control: the test script is in effect');
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#unsupported-text')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("unsupportedNoStore")'));
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('host').textContent"), '');
    await closeTarget(cdp, manager);
  });

  await check('without activeTab, tabs or host access the tab address is not readable (design.md)', async function () {
    const manager = await openManager(cdp, 'noTabAccess', app);
    const id = await tabIdOf(cdp, app.address);
    const url = await evaluate(cdp, manager.session, 'chrome.tabs.get(' + id + ').then(t => t.url === undefined ? "undefined" : t.url)');
    assert.equal(url, 'undefined');
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#unsupported-text')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("unsupportedNoUrl")'));
    await closeTarget(cdp, manager);
  });

  await check('remove access: the confirmation names the other sites that lose access', async function () {
    const other = Object.assign(await openPage(cdp, site('other.example.test')), { address: site('other.example.test') });
    const manager = await openManager(cdp, 'shared', other);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.state'), 'ready');
    await evaluate(cdp, manager.session, "document.getElementById('remove-access').click()");
    await waitFor(cdp, manager.session, visibleText('#remove-confirm'), 'remove confirmation');
    assert.deepEqual(await evaluate(cdp, manager.session, visibleList('#losing-sites li')), ['app.example.test']);
    await evaluate(cdp, manager.session, "document.getElementById('remove-no').click()");
    assert.equal(await evaluate(cdp, manager.session, visibleText('#remove-confirm')), null);
    await closeTarget(cdp, manager);
    await closeTarget(cdp, other);
  });

  await check('sites with access: lists every granted site', async function () {
    const manager = await openManager(cdp, 'shared', app);
    await evaluate(cdp, manager.session, "document.getElementById('sites-toggle').click()");
    await waitFor(cdp, manager.session, visibleText('#sites-list'), 'sites list');
    assert.deepEqual(await evaluate(cdp, manager.session, visibleList('#sites-list li .site-name')), ['app.example.test', 'example.test', 'other.example.test']);
    await closeTarget(cdp, manager);
  });

  await check('no network: the manager page cannot connect anywhere, the web page can (control)', async function () {
    const manager = await openManager(cdp, 'test', app);
    requests = [];
    const blocked = await evaluate(cdp, manager.session, 'fetch(' + JSON.stringify(site('example.test', '/net-probe-manager')) + ').then(() => "connected", e => "blocked")');
    const control = await evaluate(cdp, app.session, 'fetch(' + JSON.stringify(site('example.test', '/net-probe-page')) + ').then(() => "connected", e => "blocked " + e.message)');
    assert.equal(blocked, 'blocked');
    assert.equal(control, 'connected');
    assert.equal(requests.some(function (r) { return r.includes('net-probe-manager'); }), false, 'server got no request from the manager');
    assert.equal(requests.some(function (r) { return r.includes('net-probe-page'); }), true, 'server got the control request');
    await closeTarget(cdp, manager);
  });

  // ---- List ----
  const rowsOf = "Array.from(document.querySelectorAll('#rows tr')).filter(r => r.getClientRects().length > 0).map(r => ({ name: r.querySelector('.name').textContent, domain: r.querySelector('.domain').textContent, path: r.querySelector('.path').textContent, flags: r.querySelector('.flags').textContent, selected: r.querySelector('input[type=checkbox]').checked }))";
  const browserCookies = async function () {
    return (await cdp.send('Storage.getCookies')).result.cookies;
  };
  for (const host of ['example.test', 'sub.app.example.test', 'other.example.test', 'third.test']) {
    const page = await openPage(cdp, site(host));
    await closeTarget(cdp, page);
  }
  const stored = await browserCookies();
  for (const name of ['parentonly', 'subonly', 'otheronly']) {
    if (!stored.some(function (c) { return c.name === name; })) {
      throw new Error('test cookie ' + name + ' was not stored');
    }
  }
  const crosspartStored = stored.some(function (c) { return c.name === 'crosspart'; });
  console.log('note: third-party partitioned cookie ' + (stored.some(function (c) { return c.name === 'thirdpart'; }) ? 'stored' : 'not stored') + ' by this browser; own partitioned cookie ' + (stored.some(function (c) { return c.name === 'selfpart'; }) ? 'stored' : 'not stored') + '; cross-site partitioned cookie of the host ' + (crosspartStored ? 'stored' : 'not stored'));
  const selfpartStored = stored.some(function (c) { return c.name === 'selfpart'; });
  const manager = await openManager(cdp, 'test', app);
  await cdp.send('Target.activateTarget', { targetId: manager.targetId });
  await waitFor(cdp, manager.session, "document.querySelectorAll('#rows tr').length > 0", 'cookie rows');

  await check('list: exactly the cookies the browser sends to the host, for any path', async function () {
    const rows = await evaluate(cdp, manager.session, rowsOf);
    const names = rows.map(function (r) { return r.name + '@' + r.domain + r.path; }).sort();
    const expected = ['appdomain@.app.example.test/', 'deep@app.example.test/admin', 'dup@.example.test/', 'dup@app.example.test/', 'dup@app.example.test/admin',
      'hostonly@app.example.test/', 'http_only@app.example.test/', 'parent@.example.test/', 'xss@app.example.test/'];
    if (selfpartStored) {
      expected.push('selfpart@app.example.test/');
    }
    assert.deepEqual(names, expected.sort());
  });

  await check('list: cookies of other hosts and third-party partitions are not shown', async function () {
    const names = (await evaluate(cdp, manager.session, rowsOf)).map(function (r) { return r.name; });
    for (const name of ['parentonly', 'otheronly', 'subonly', 'thirdpart']) {
      assert.equal(names.includes(name), false, name);
    }
  });

  if (crosspartStored) {
    await check('list: a cookie of the host partitioned under another site is not shown', async function () {
      const names = (await evaluate(cdp, manager.session, rowsOf)).map(function (r) { return r.name; });
      assert.equal(names.includes('crosspart'), false);
    });
  } else {
    notApplicable('list: a cookie of the host partitioned under another site is not shown', 'the browser did not store the cross-site partitioned test cookie');
  }

  await check('list: HttpOnly cookie is shown with its flag', async function () {
    const row = (await evaluate(cdp, manager.session, rowsOf)).find(function (r) { return r.name === 'http_only'; });
    assert.ok(row.flags.includes('HttpOnly'), row.flags);
  });

  await check('list: a value with HTML is shown as text only, cut with an ellipsis', async function () {
    const xss = stored.find(function (c) { return c.name === 'xss'; });
    assert.ok(xss, 'xss cookie stored');
    const cell = await evaluate(cdp, manager.session, "(() => { const r = Array.from(document.querySelectorAll('#rows tr')).find(r => r.querySelector('.name').textContent === 'xss'); const c = r.querySelector('.value'); return { nodes: c.childNodes.length, type: c.firstChild.nodeType, text: c.textContent, cut: c.scrollWidth > c.clientWidth, overflow: getComputedStyle(c).textOverflow, images: document.querySelectorAll('#rows img').length }; })()");
    assert.equal(cell.nodes, 1);
    assert.equal(cell.type, 3);
    assert.equal(cell.text, xss.value);
    assert.equal(cell.text, XSS_VALUE);
    assert.equal(cell.images, 0);
    assert.equal(cell.cut, true);
    assert.equal(cell.overflow, 'ellipsis');
  });

  await check('list: every cell shows its full text on hover (title), the value with HTML too', async function () {
    const cells = await evaluate(cdp, manager.session, "Array.from(document.querySelectorAll('#rows td:not(:first-child)')).map(c => [c.className, c.textContent, c.getAttribute('title')])");
    assert.ok(cells.length > 0);
    for (const [name, text, title] of cells) {
      assert.equal(title, text, name);
    }
    assert.ok(cells.some(function (c) { return c[0] === 'value' && c[2] === XSS_VALUE; }), 'the value with HTML is the title as text');
    assert.equal(await evaluate(cdp, manager.session, "document.querySelectorAll('#rows img').length"), 0);
  });

  if (selfpartStored) {
    await check('list: the site\'s own partitioned cookie is shown as partitioned', async function () {
      const row = (await evaluate(cdp, manager.session, rowsOf)).find(function (r) { return r.name === 'selfpart'; });
      assert.ok(row.flags.includes('Partitioned'), row.flags);
    });
  } else {
    notApplicable('list: the site\'s own partitioned cookie is shown as partitioned', 'the browser did not store the partitioned test cookie');
  }

  await check('search: name, value, domain and path, any letter case', async function () {
    await evaluate(cdp, manager.session, "(() => { const s = document.getElementById('search'); s.value = 'dup'; s.dispatchEvent(new Event('input')); })()");
    assert.equal((await evaluate(cdp, manager.session, rowsOf)).length, 3);
    await evaluate(cdp, manager.session, "(() => { const s = document.getElementById('search'); s.value = 'ADMIN'; s.dispatchEvent(new Event('input')); })()");
    const names = (await evaluate(cdp, manager.session, rowsOf)).map(function (r) { return r.name + r.path; }).sort();
    assert.deepEqual(names, ['deep/admin', 'dup/admin']);
  });

  await check('select all: only the rows the search shows, kept after the search is cleared', async function () {
    await evaluate(cdp, manager.session, "(() => { const s = document.getElementById('search'); s.value = 'dup'; s.dispatchEvent(new Event('input')); document.getElementById('select-all').click(); s.value = ''; s.dispatchEvent(new Event('input')); })()");
    const rows = await evaluate(cdp, manager.session, rowsOf);
    const selected = rows.filter(function (r) { return r.selected; }).map(function (r) { return r.name; });
    assert.deepEqual(selected, ['dup', 'dup', 'dup']);
    assert.equal(rows.length > 3, true);
    await evaluate(cdp, manager.session, "document.getElementById('select-all').click(); document.getElementById('select-all').click()");
    assert.equal((await evaluate(cdp, manager.session, rowsOf)).filter(function (r) { return r.selected; }).length, 0);
  });

  await check('live: a cookie the page sets appears without reopening', async function () {
    await evaluate(cdp, app.session, "document.cookie = 'live=1; path=/'");
    await waitFor(cdp, manager.session, "Array.from(document.querySelectorAll('#rows .name')).some(n => n.textContent === 'live')", 'live row', 20);
  });

  await check('live: a cookie of another host does not refresh the list', async function () {
    const other = await openPage(cdp, site('other.example.test', '/x'));
    await cdp.send('Target.activateTarget', { targetId: manager.targetId });
    await sleep(300);
    const before = await evaluate(cdp, manager.session, 'document.body.dataset.renders');
    await evaluate(cdp, other.session, "document.cookie = 'otherlive=1; path=/'");
    await sleep(1000);
    assert.equal(await evaluate(cdp, manager.session, 'document.body.dataset.renders'), before);
    await evaluate(cdp, app.session, "document.cookie = 'live2=1; path=/'");
    await waitFor(cdp, manager.session, 'document.body.dataset.renders !== ' + JSON.stringify(before), 'control: a cookie of the host refreshes', 20);
    await closeTarget(cdp, other);
  });

  // ---- Add, edit, delete ----
  const clear = "(() => { const s = document.getElementById('search'); s.value = ''; s.dispatchEvent(new Event('input')); })()";
  await evaluate(cdp, manager.session, clear);
  const findCookie = async function (name, domain, path) {
    return (await browserCookies()).filter(function (c) { return c.name === name && (domain === undefined || c.domain === domain) && (path === undefined || c.path === path); });
  };
  const rowExpression = function (name, domain, path) {
    return "Array.from(document.querySelectorAll('#rows tr')).find(r => r.querySelector('.name').textContent === " + JSON.stringify(name)
      + (domain === undefined ? '' : " && r.querySelector('.domain').textContent === " + JSON.stringify(domain))
      + (path === undefined ? '' : " && r.querySelector('.path').textContent === " + JSON.stringify(path)) + ')';
  };
  const openEditor = async function (name, domain, path) {
    await waitFor(cdp, manager.session, '!!' + rowExpression(name, domain, path), 'row ' + name);
    await evaluate(cdp, manager.session, rowExpression(name, domain, path) + ".querySelector('.name').click()");
    await waitFor(cdp, manager.session, visibleText('#editor'), 'editor');
  };
  const setField = function (id, value) {
    return evaluate(cdp, manager.session, "(() => { const f = document.getElementById(" + JSON.stringify(id) + "); if (f.type === 'checkbox') { f.checked = " + JSON.stringify(value) + "; } else { f.value = " + JSON.stringify(value) + "; } f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); })()");
  };
  const save = async function () {
    await evaluate(cdp, manager.session, "document.getElementById('f-save').click()");
    await waitFor(cdp, manager.session, "document.getElementById('editor').hidden || !document.getElementById('f-error').hidden", 'save finished');
    return evaluate(cdp, manager.session, "document.getElementById('editor').hidden ? 'saved' : document.getElementById('f-error').textContent");
  };
  const snapshot = async function () {
    return (await browserCookies()).map(function (c) { return [c.name, c.domain, c.path, c.value, c.expires, c.secure, c.httpOnly, c.sameSite || '', JSON.stringify(c.partitionKey || null)].join('|'); }).sort();
  };

  await check('add: a host-only session cookie', async function () {
    await evaluate(cdp, manager.session, "document.getElementById('add').click()");
    await waitFor(cdp, manager.session, visibleText('#editor'), 'editor');
    await setField('f-name', 'made');
    await setField('f-value', 'v1');
    assert.equal(await save(), 'saved');
    const made = await findCookie('made');
    assert.equal(made.length, 1);
    assert.equal(made[0].domain, 'app.example.test');
    assert.equal(made[0].session, true);
    await waitFor(cdp, manager.session, '!!' + rowExpression('made'), 'made row', 20);
  });

  await check('edit: saving a long HTML value unchanged keeps it byte-identical', async function () {
    await openEditor('xss');
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('f-value').value"), XSS_VALUE);
    assert.equal(await save(), 'saved');
    const xss = await findCookie('xss');
    assert.equal(xss.length, 1);
    assert.equal(xss[0].value, XSS_VALUE);
  });

  await check('edit: changing the value keeps the same cookie', async function () {
    await openEditor('deep');
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('f-key-note').hidden"), true);
    await setField('f-value', 'changed');
    assert.equal(await save(), 'saved');
    const deep = await findCookie('deep');
    assert.equal(deep.length, 1);
    assert.equal(deep[0].value, 'changed');
    assert.equal(deep[0].path, '/admin');
  });

  await check('edit: renaming creates the new cookie and deletes the old one', async function () {
    await openEditor('hostonly');
    await setField('f-name', 'renamed');
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('f-key-note').hidden"), false);
    assert.equal(await save(), 'saved');
    assert.equal((await findCookie('renamed', 'app.example.test', '/')).length, 1);
    assert.equal((await findCookie('hostonly')).length, 0);
  });

  await check('edit: changing the path moves the cookie, the other cookies stay', async function () {
    await openEditor('parent');
    await setField('f-path', '/x');
    assert.equal(await save(), 'saved');
    assert.equal((await findCookie('parent', '.example.test', '/x')).length, 1);
    assert.equal((await findCookie('parent', '.example.test', '/')).length, 0);
    assert.equal((await findCookie('dup', '.example.test', '/')).length, 1);
  });

  await check('edit: the browser refuses SameSite=None without Secure; the error is shown and nothing changes', async function () {
    const before = await snapshot();
    await openEditor('made');
    await setField('f-samesite', 'no_restriction');
    await setField('f-secure', false);
    const result = await save();
    assert.notEqual(result, 'saved');
    assert.ok(result.length > 0);
    assert.deepEqual(await snapshot(), before);
    await evaluate(cdp, manager.session, "document.getElementById('f-cancel').click()");
  });

  await check('add: a __Host- cookie with a domain is refused, nothing is written', async function () {
    const before = await snapshot();
    await evaluate(cdp, manager.session, "document.getElementById('add').click()");
    await waitFor(cdp, manager.session, visibleText('#editor'), 'editor');
    await setField('f-name', '__Host-x');
    await setField('f-value', '1');
    await setField('f-secure', true);
    await setField('f-domain', 'example.test');
    assert.notEqual(await save(), 'saved');
    assert.deepEqual(await snapshot(), before);
    await evaluate(cdp, manager.session, "document.getElementById('f-cancel').click()");
  });

  await check('edit: a past expiry is refused by the form', async function () {
    const before = await snapshot();
    await openEditor('made');
    await setField('f-session', false);
    await setField('f-expires', '2001-01-01T00:00:00');
    assert.equal(await save(), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("errorPast")'));
    assert.deepEqual(await snapshot(), before);
    await evaluate(cdp, manager.session, "document.getElementById('f-cancel').click()");
  });

  await check('edit: of three cookies named dup, only the one edited changes', async function () {
    await openEditor('dup', 'app.example.test', '/admin');
    await setField('f-value', 'admin2');
    assert.equal(await save(), 'saved');
    assert.equal((await findCookie('dup', 'app.example.test', '/admin'))[0].value, 'admin2');
    assert.equal((await findCookie('dup', 'app.example.test', '/'))[0].value, 'root');
    assert.equal((await findCookie('dup', '.example.test', '/'))[0].value, 'parent');
  });

  const selectRow = async function (name, domain, path) {
    await waitFor(cdp, manager.session, '!!' + rowExpression(name, domain, path), 'row ' + name);
    return evaluate(cdp, manager.session, rowExpression(name, domain, path) + ".querySelector('input[type=checkbox]').click()");
  };

  await check('delete: inline confirmation; Cancel removes nothing, Delete removes exactly the selected', async function () {
    await selectRow('made');
    await selectRow('renamed');
    const before = await snapshot();
    await evaluate(cdp, manager.session, "document.getElementById('delete').click()");
    await waitFor(cdp, manager.session, visibleText('#delete-confirm'), 'delete confirmation');
    await evaluate(cdp, manager.session, "document.getElementById('delete-no').click()");
    assert.deepEqual(await snapshot(), before);
    await evaluate(cdp, manager.session, "document.getElementById('delete').click()");
    await waitFor(cdp, manager.session, visibleText('#delete-confirm'), 'delete confirmation');
    await evaluate(cdp, manager.session, "document.getElementById('delete-yes').click()");
    await waitFor(cdp, manager.session, "document.getElementById('delete-confirm').hidden", 'delete finished');
    const after = await snapshot();
    assert.deepEqual(after, before.filter(function (line) { return !line.startsWith('made|') && !line.startsWith('renamed|'); }));
  });

  await check('delete: of three cookies named dup, only the selected one is deleted', async function () {
    await selectRow('dup', 'app.example.test', '/');
    await evaluate(cdp, manager.session, "document.getElementById('delete').click()");
    await waitFor(cdp, manager.session, visibleText('#delete-confirm'), 'delete confirmation');
    await evaluate(cdp, manager.session, "document.getElementById('delete-yes').click()");
    await waitFor(cdp, manager.session, "document.getElementById('delete-confirm').hidden", 'delete finished');
    assert.equal((await findCookie('dup', 'app.example.test', '/')).length, 0);
    assert.equal((await findCookie('dup', 'app.example.test', '/admin')).length, 1);
    assert.equal((await findCookie('dup', '.example.test', '/')).length, 1);
  });

  await check('delete: an HttpOnly cookie', async function () {
    await selectRow('http_only');
    await evaluate(cdp, manager.session, "document.getElementById('delete').click()");
    await waitFor(cdp, manager.session, visibleText('#delete-confirm'), 'delete confirmation');
    await evaluate(cdp, manager.session, "document.getElementById('delete-yes').click()");
    await waitFor(cdp, manager.session, "document.getElementById('delete-confirm').hidden", 'delete finished');
    assert.equal((await findCookie('http_only')).length, 0);
  });

  // Measured in Brave, Chrome and Edge 159 (probe/probe-review.mjs): an expiring set with an
  // empty name and an empty value is refused, so such a cookie needs a non-empty value to delete.
  await check('delete: a cookie with an empty name', async function () {
    await evaluate(cdp, manager.session, "chrome.cookies.set({ url: " + JSON.stringify(site('app.example.test', '/nameless')) + ", name: '', value: 'nameless', path: '/nameless', storeId: '0' })");
    assert.equal((await findCookie('', 'app.example.test', '/nameless')).length, 1, 'control: the cookie exists');
    await selectRow('', 'app.example.test', '/nameless');
    await evaluate(cdp, manager.session, "document.getElementById('delete').click()");
    await waitFor(cdp, manager.session, visibleText('#delete-confirm'), 'delete confirmation');
    await evaluate(cdp, manager.session, "document.getElementById('delete-yes').click()");
    await waitFor(cdp, manager.session, "document.getElementById('delete-confirm').hidden", 'delete finished');
    assert.equal((await findCookie('', 'app.example.test', '/nameless')).length, 0);
  });

  if (selfpartStored) {
    await check('edit: a partitioned cookie keeps its partition', async function () {
      const before = (await findCookie('selfpart'))[0];
      await openEditor('selfpart');
      await setField('f-value', '2');
      assert.equal(await save(), 'saved');
      const after = await findCookie('selfpart');
      assert.equal(after.length, 1);
      assert.equal(after[0].value, '2');
      assert.deepEqual(after[0].partitionKey, before.partitionKey);
    });
  } else {
    notApplicable('edit: a partitioned cookie keeps its partition', 'the browser did not store the partitioned test cookie');
  }

  await check('host changed: no write for the old site, the notice is shown', async function () {
    await openEditor('deep');
    await setField('f-value', 'must-not-be-written');
    await cdp.send('Page.navigate', { url: site('other.example.test', '/moved') }, app.session);
    await waitFor(cdp, app.session, 'location.href === ' + JSON.stringify(site('other.example.test', '/moved')) + " && document.readyState === 'complete'", 'navigation');
    await evaluate(cdp, manager.session, "document.getElementById('f-save').click()");
    await waitFor(cdp, manager.session, visibleText('#notice'), 'notice');
    assert.equal((await findCookie('deep'))[0].value, 'changed');
    assert.notEqual(await evaluate(cdp, manager.session, "document.getElementById('host').textContent"), 'app.example.test');
    await cdp.send('Page.navigate', { url: app.address }, app.session);
    await waitFor(cdp, app.session, 'location.href === ' + JSON.stringify(app.address) + " && document.readyState === 'complete'", 'navigation back');
    await cdp.send('Page.reload', {}, manager.session);
    await waitFor(cdp, manager.session, "document.body.dataset.state === 'ready' && document.getElementById('host').textContent === 'app.example.test' && document.querySelectorAll('#rows tr').length > 0", 'manager again for app.example.test');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#notice')), null, 'notice gone after reopening');
  });

  // ---- Copy and export ----
  await cdp.send('Browser.grantPermissions', { origin: 'chrome-extension://' + cdp.ids.test, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: false });
  await cdp.send('Target.activateTarget', { targetId: manager.targetId });
  await evaluate(cdp, manager.session, clear);
  // Raw cookies of the table rows, in table order, read with chrome.cookies.getAll.
  const tableCookies = async function (onlySelected) {
    return evaluate(cdp, manager.session, "(async () => { const all = (await chrome.cookies.getAll({ domain: 'example.test' })).concat(await chrome.cookies.getAll({ domain: 'example.test', partitionKey: {} })); const key = c => c.name + '|' + c.domain + '|' + c.path + '|' + (c.partitionKey ? c.partitionKey.topLevelSite : '') + '|' + c.storeId; const byKey = new Map(all.map(c => [key(c), c])); return Array.from(document.querySelectorAll('#rows tr')).filter(r => " + (onlySelected ? "r.querySelector('input[type=checkbox]').checked" : 'true') + ").map(r => byKey.get(r.dataset.key)); })()");
  };
  const clipboard = function () {
    return evaluate(cdp, manager.session, 'navigator.clipboard.readText()');
  };
  const clearSelection = "(() => { const a = document.getElementById('select-all'); if (a.checked || a.indeterminate) { a.checked = true; a.click(); if (a.checked) a.click(); } })()";
  const waitDownload = async function (pattern) {
    for (let i = 0; i < 100; i++) {
      const names = existsSync(downloads) ? readdirSync(downloads).filter(function (n) { return pattern.test(n); }) : [];
      if (names.length === 1) {
        const path = join(downloads, names[0]);
        const size = statSync(path).size;
        await sleep(150);
        if (size > 0 && statSync(path).size === size) {
          return { name: names[0], text: readFileSync(path, 'utf8') };
        }
      }
      await sleep(100);
    }
    throw new Error('no download matching ' + pattern + ' (folder: ' + (existsSync(downloads) ? readdirSync(downloads).join(', ') : 'none') + ')');
  };

  await check('copy: value of the one selected cookie', async function () {
    await evaluate(cdp, manager.session, clearSelection);
    await selectRow('xss');
    await evaluate(cdp, manager.session, "document.getElementById('copy-value').click()");
    await waitFor(cdp, manager.session, visibleText('#status'), 'status');
    assert.equal(await clipboard(), XSS_VALUE);
  });

  await check('copy: value needs exactly one selected cookie', async function () {
    await selectRow('appdomain');
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('copy-value').disabled"), true);
    await evaluate(cdp, manager.session, clearSelection);
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('copy-value').disabled"), true);
  });

  await check('copy: one cookie says "1 cookie copied." (singular)', async function () {
    await evaluate(cdp, manager.session, clearSelection);
    await selectRow('appdomain');
    await evaluate(cdp, manager.session, "document.getElementById('copy-json').click()");
    await waitFor(cdp, manager.session, visibleText('#status'), 'status');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#status')), '1 cookie copied.');
    await evaluate(cdp, manager.session, clearSelection);
  });

  await check('copy: selected cookies as JSON and as cookies.txt', async function () {
    await selectRow('appdomain');
    await selectRow('deep');
    const chosen = await tableCookies(true);
    assert.equal(chosen.length, 2);
    await evaluate(cdp, manager.session, "document.getElementById('copy-json').click()");
    await sleep(200);
    assert.equal(await clipboard(), format.toJson(chosen));
    await evaluate(cdp, manager.session, "document.getElementById('copy-txt').click()");
    await sleep(200);
    assert.equal(await clipboard(), format.toNetscape(chosen).text);
    await evaluate(cdp, manager.session, clearSelection);
  });

  await check('copy: Cookie header of the tab address (path and scheme), longer paths first', async function () {
    await evaluate(cdp, manager.session, "document.getElementById('copy-header').click()");
    await sleep(300);
    const header = await clipboard();
    const parts = header.split('; ');
    for (const part of ['appdomain=1', 'dup=parent', 'live=1']) {
      assert.ok(parts.includes(part), part + ' in ' + header.slice(0, 200));
    }
    for (const name of ['deep=', 'parent=1', 'dup=admin2']) {
      assert.ok(!parts.some(function (p) { return p.startsWith(name); }), name + ' must not be in the header');
    }
    assert.ok(parts.some(function (p) { return p.startsWith('xss='); }));
  });

  await check('export: all shown cookies as JSON, file name with host and time, warning shown', async function () {
    rmSync(downloads, { recursive: true, force: true });
    await evaluate(cdp, manager.session, clearSelection);
    const all = await tableCookies(false);
    await evaluate(cdp, manager.session, "document.getElementById('export-json').click()");
    const file = await waitDownload(/\.json$/);
    assert.match(file.name, /^cookies-app\.example\.test-\d{8}-\d{6}\.json$/);
    assert.equal(file.text, format.toJson(all));
    assert.equal(await evaluate(cdp, manager.session, visibleText('#status')), await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("exportWarning")'));
  });

  await check('export: cookies.txt leaves partitioned cookies out and says how many', async function () {
    rmSync(downloads, { recursive: true, force: true });
    await evaluate(cdp, manager.session, "document.getElementById('status').hidden = true");
    const all = await tableCookies(false);
    await evaluate(cdp, manager.session, "document.getElementById('export-txt').click()");
    const file = await waitDownload(/\.txt$/);
    const expected = format.toNetscape(all);
    assert.equal(file.text, expected.text);
    const status = await evaluate(cdp, manager.session, visibleText('#status'));
    assert.ok(status.startsWith(await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("exportWarning")')), status);
    if (selfpartStored) {
      assert.equal(expected.excludedPartitioned, 1);
      assert.ok(status.includes(await evaluate(cdp, manager.session, 'chrome.i18n.getMessage("exportPartitionedLeftOutOne")')), status);
    }
  });

  // ---- Import ----
  const FUTURE = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
  const importJson = JSON.stringify([
    { name: 'imp1', value: 'a', domain: 'app.example.test', path: '/', secure: true, httpOnly: false, sameSite: 'lax', session: true },
    { name: 'imp2', value: 'b', domain: '.example.test', path: '/', secure: true, httpOnly: true, sameSite: 'strict', session: false, expirationDate: FUTURE },
    { name: 'appdomain', value: 'replaced', domain: '.app.example.test', path: '/', secure: false, httpOnly: false, sameSite: 'unspecified', session: true },
    { name: 'evil', value: 'x', domain: 'evil.com', path: '/', session: true },
    { name: 'old', value: 'x', domain: 'app.example.test', path: '/', session: false, expirationDate: 1000000000 },
  ]);
  const openImport = async function () {
    await evaluate(cdp, manager.session, "document.getElementById('import').click()");
    await waitFor(cdp, manager.session, visibleText('#import-panel'), 'import panel');
  };
  const message = function (key, substitutions) {
    return evaluate(cdp, manager.session, 'chrome.i18n.getMessage(' + JSON.stringify(key) + ', ' + JSON.stringify(substitutions || []) + ')');
  };
  const preview = async function () {
    await evaluate(cdp, manager.session, "document.getElementById('import-check').click()");
    await waitFor(cdp, manager.session, visibleText('#import-summary') + ' || ' + visibleText('#import-error'), 'preview');
    return { summary: await evaluate(cdp, manager.session, visibleText('#import-summary')), error: await evaluate(cdp, manager.session, visibleText('#import-error')), skipped: await evaluate(cdp, manager.session, visibleList('#import-skipped li')) };
  };
  const setFile = async function (path) {
    const documentNode = (await cdp.send('DOM.getDocument', {}, manager.session)).result.root.nodeId;
    const input = (await cdp.send('DOM.querySelector', { nodeId: documentNode, selector: '#import-file' }, manager.session)).result.nodeId;
    const reply = await cdp.send('DOM.setFileInputFiles', { nodeId: input, files: [path] }, manager.session);
    if (reply.error) {
      throw new Error(reply.error.message);
    }
  };

  await check('import: pasted JSON preview counts what is written, replaced and skipped, nothing written yet', async function () {
    await evaluate(cdp, manager.session, clear);
    const before = await snapshot();
    await openImport();
    await setField('import-text', importJson);
    const result = await preview();
    assert.equal(result.summary, await message('importSummary', ['3', '1', '2']));
    assert.deepEqual(result.skipped, [await message('importSkippedEntry', ['4', await message('reasonForeignDomain')]), await message('importSkippedEntry', ['5', await message('reasonExpired')])]);
    assert.deepEqual(await snapshot(), before);
  });

  await check('import: Import writes the valid cookies', async function () {
    await evaluate(cdp, manager.session, "document.getElementById('import-run').click()");
    await waitFor(cdp, manager.session, visibleText('#import-result'), 'import result');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#import-result')), await message('importDone', ['3', '0']));
    assert.equal((await findCookie('imp1', 'app.example.test', '/')).length, 1);
    const imp2 = await findCookie('imp2', '.example.test', '/');
    assert.equal(imp2.length, 1);
    assert.equal(imp2[0].httpOnly, true);
    assert.equal(Math.round(imp2[0].expires), FUTURE);
    assert.equal((await findCookie('appdomain', '.app.example.test', '/'))[0].value, 'replaced');
    assert.equal((await findCookie('evil')).length, 0);
    assert.equal((await findCookie('old')).length, 0);
    await waitFor(cdp, manager.session, '!!' + rowExpression('imp1'), 'imp1 row', 20);
  });

  await check('import: a cookies.txt file with BOM and CRLF gives the same preview as the clean text', async function () {
    const clean = '# Netscape HTTP Cookie File\n'
      + 'app.example.test\tFALSE\t/\tTRUE\t0\timp3\tc\n'
      + '.example.test\tTRUE\t/\tFALSE\t' + FUTURE + '\timp4\td\n'
      + 'evil.com\tFALSE\t/\tFALSE\t0\tbad\tv\n';
    await openImport();
    await setField('import-text', clean);
    const pasted = await preview();
    const path = join(work, 'cookies-crlf.txt');
    writeFileSync(path, '\uFEFF' + clean.split('\n').join('\r\n'));
    await openImport();
    await setFile(path);
    await waitFor(cdp, manager.session, visibleText('#import-summary') + ' || ' + visibleText('#import-error'), 'file preview');
    const fromFile = { summary: await evaluate(cdp, manager.session, visibleText('#import-summary')), skipped: await evaluate(cdp, manager.session, visibleList('#import-skipped li')) };
    assert.equal(fromFile.summary, pasted.summary);
    assert.equal(fromFile.summary, await message('importSummary', ['2', '0', '1']));
    assert.equal(fromFile.skipped.length, 1);
    await evaluate(cdp, manager.session, "document.getElementById('import-run').click()");
    await waitFor(cdp, manager.session, visibleText('#import-result'), 'import result');
    assert.equal((await findCookie('imp3')).length, 1);
    assert.equal((await findCookie('imp4', '.example.test', '/')).length, 1);
  });

  await check('import: a file over 1 MB is refused, nothing written', async function () {
    const before = await snapshot();
    const path = join(work, 'big.json');
    writeFileSync(path, '[' + ' '.repeat(1048576) + ']');
    await openImport();
    await setFile(path);
    await waitFor(cdp, manager.session, visibleText('#import-error'), 'error');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#import-error')), await message('importTooLarge'));
    assert.equal(await evaluate(cdp, manager.session, "document.getElementById('import-run').disabled || document.getElementById('import-run').hidden"), true);
    assert.deepEqual(await snapshot(), before);
  });

  await check('import: an entry the browser refuses is reported, the others are written', async function () {
    await openImport();
    await setField('import-text', JSON.stringify([
      { name: '__Host-bad', value: '1', domain: '.example.test', path: '/', secure: true, session: true },
      { name: 'imp5', value: 'e', domain: 'app.example.test', path: '/', session: true },
    ]));
    const result = await preview();
    assert.equal(result.summary, await message('importSummary', ['2', '0', '0']));
    await evaluate(cdp, manager.session, "document.getElementById('import-run').click()");
    await waitFor(cdp, manager.session, visibleText('#import-result'), 'import result');
    assert.equal(await evaluate(cdp, manager.session, visibleText('#import-result')), await message('importDone', ['1', '1']));
    const refused = await evaluate(cdp, manager.session, visibleList('#import-refused li'));
    assert.equal(refused.length, 1);
    assert.ok(refused[0].startsWith('__Host-bad: '), refused[0]);
    assert.equal((await findCookie('__Host-bad')).length, 0);
    assert.equal((await findCookie('imp5')).length, 1);
  });

  // ---- Real popup, language, look, readiness time ----
  await check('real popup: the shortcut opens the popup, which reads the tab address through activeTab and asks for access', async function () {
    await cdp.send('Target.activateTarget', { targetId: app.targetId });
    await waitFor(cdp, app.session, 'location.href === ' + JSON.stringify(app.address) + " && document.visibilityState === 'visible'", 'app page in front');
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type: type, modifiers: 1 | 8, key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67 }, app.session);
    }
    const popupUrl = 'chrome-extension://' + cdp.ids.real + '/popup.html';
    let target = null;
    for (let i = 0; i < 60 && target === null; i++) {
      target = (await cdp.send('Target.getTargets')).result.targetInfos.find(function (t) { return t.url === popupUrl; }) || null;
      if (target === null) {
        await sleep(100);
      }
    }
    if (target === null) {
      console.log('note: targets after the shortcut: ' + JSON.stringify((await cdp.send('Target.getTargets')).result.targetInfos.map(function (t) { return t.type + ' ' + t.url; })));
    }
    assert.ok(target !== null, 'popup target opened');
    const session = (await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).result.sessionId;
    await waitFor(cdp, session, "document.body && document.body.dataset.state && document.body.dataset.state !== 'loading'", 'popup state');
    assert.equal(await evaluate(cdp, session, 'document.body.dataset.state'), 'no-access');
    assert.equal(await evaluate(cdp, session, "document.getElementById('host').textContent"), 'app.example.test');
    assert.deepEqual(await evaluate(cdp, session, visibleList('#grant-domains li')), ['app.example.test', 'example.test']);
    await cdp.send('Target.closeTarget', { targetId: target.targetId });
  });

  await check('language: Indonesian texts come from _locales/id', async function () {
    const page = await openManager(cdp, 'indonesian', app);
    assert.equal(await evaluate(cdp, page.session, 'document.documentElement.lang'), 'id');
    assert.equal(await evaluate(cdp, page.session, "document.getElementById('add').textContent"), 'Tambah');
    assert.equal(await evaluate(cdp, page.session, "document.getElementById('search').placeholder"), 'Cari nama, value, domain, atau path');
    await closeTarget(cdp, page);
  });

  const lowContrast = "(() => { const lum = c => { const v = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }; const bg = el => { while (el) { const c = getComputedStyle(el).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') return c; el = el.parentElement; } return 'rgb(255, 255, 255)'; }; const low = []; for (const el of document.querySelectorAll('body *')) { if (el.getClientRects().length === 0 || !Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim() !== '')) continue; const style = getComputedStyle(el); const a = lum(style.color), b = lum(bg(el)); let ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); if (el.closest('button:disabled')) continue; if (ratio < 4.5) low.push(el.tagName + '#' + el.id + '.' + el.className + ' ' + ratio.toFixed(2)); } return low; })()";
  await check('look: every visible text has contrast 4.5:1 or more (no access, list, editor, import preview)', async function () {
    const noAccess = await openManager(cdp, 'noAccess', app);
    assert.deepEqual(await evaluate(cdp, noAccess.session, lowContrast), [], 'no access');
    await closeTarget(cdp, noAccess);
    await evaluate(cdp, manager.session, 'document.getElementById("import-close").click()');
    await selectRow('xss');
    await evaluate(cdp, manager.session, "document.getElementById('copy-value').click()");
    await waitFor(cdp, manager.session, visibleText('#status'), 'status');
    assert.deepEqual(await evaluate(cdp, manager.session, lowContrast), [], 'list');
    await openEditor('deep');
    assert.deepEqual(await evaluate(cdp, manager.session, lowContrast), [], 'editor');
    await evaluate(cdp, manager.session, "document.getElementById('f-cancel').click()");
    await openImport();
    await setField('import-text', importJson);
    await preview();
    assert.deepEqual(await evaluate(cdp, manager.session, lowContrast), [], 'import preview');
    await evaluate(cdp, manager.session, 'document.getElementById("import-close").click()');
  });

  await check('readiness time with 30 and 150 cookies on the site (reported)', async function () {
    for (const total of [30, 150]) {
      await evaluate(cdp, app.session, '(() => { const have = document.cookie.split("; ").length; for (let i = 0; i < ' + total + ' + 5 - have; i++) document.cookie = "bulk" + Date.now() + "_" + i + "=1; path=/"; })()');
      const rows = await evaluate(cdp, manager.session, "(async () => (await chrome.cookies.getAll({ domain: 'example.test' })).length)()");
      const page = await openManager(cdp, 'test', app);
      await waitFor(cdp, page.session, "document.body.dataset.readyMs !== undefined", 'ready time');
      const ms = await evaluate(cdp, page.session, 'Number(document.body.dataset.readyMs)');
      const shown = await evaluate(cdp, page.session, "document.querySelectorAll('#rows tr').length");
      console.log('note: readiness ' + ms + ' ms after the page started, ' + shown + ' cookies shown (' + rows + ' in the browser for example.test before)');
      assert.ok(shown >= total, 'at least ' + total + ' rows, got ' + shown);
      await closeTarget(cdp, page);
    }
  });

  // ---- Incognito: a second browser started with --incognito (its first tab is a real
  // incognito tab; tabs made later over CDP are normal tabs) ----
  await stopBrowser();
  // Microsoft Edge names its private mode InPrivate and starts it with --inprivate; it ignores
  // --incognito (measured in Edge 159: the first tab was not private).
  const privateFlag = BROWSER.includes('Microsoft Edge') ? '--inprivate' : '--incognito';
  const otr = await startBrowser('profile-incognito', [privateFlag], ['incognito'], true);
  const firstTab = (await otr.send('Target.getTargets')).result.targetInfos.find(function (t) { return t.type === 'page' && t.url === 'about:blank'; });
  const privateSession = (await otr.send('Target.attachToTarget', { targetId: firstTab.targetId, flatten: true })).result.sessionId;
  const privateAddress = site('app.example.test', '/plain?private');
  await otr.send('Page.navigate', { url: privateAddress }, privateSession);
  await waitFor(otr, privateSession, 'location.href === ' + JSON.stringify(privateAddress) + " && document.readyState === 'complete'", 'private page');
  await evaluate(otr, privateSession, "document.cookie = 'privateonly=1; path=/'");
  const normalAddress = site('app.example.test', '/plain?normal');
  const normal = await openPage(otr, normalAddress);
  await evaluate(otr, normal.session, "document.cookie = 'normalonly=1; path=/'");
  helper = await openPage(otr, 'chrome-extension://' + otr.ids.incognito + '/popup.html?tab=0');
  const rowNames = "Array.from(document.querySelectorAll('#rows .name')).map(n => n.textContent)";

  await check('incognito: the manager of an incognito tab shows only the incognito cookies', async function () {
    assert.equal(await evaluate(otr, helper.session, '(async () => (await chrome.tabs.query({})).find(t => t.url === ' + JSON.stringify(privateAddress) + ').incognito)()'), true, 'control: the first tab is incognito');
    const page = await openManager(otr, 'incognito', { address: privateAddress });
    await waitFor(otr, page.session, "document.querySelectorAll('#rows tr').length > 0", 'rows');
    const names = await evaluate(otr, page.session, rowNames);
    assert.ok(names.includes('privateonly'), names.join(','));
    assert.equal(names.includes('normalonly'), false);
    await closeTarget(otr, page);
  });

  await check('incognito: the manager of a normal tab shows no incognito cookie', async function () {
    const page = await openManager(otr, 'incognito', { address: normalAddress });
    await waitFor(otr, page.session, "document.querySelectorAll('#rows tr').length > 0", 'rows');
    const names = await evaluate(otr, page.session, rowNames);
    assert.ok(names.includes('normalonly'), names.join(','));
    assert.equal(names.includes('privateonly'), false);
    await closeTarget(otr, page);
  });

  // Measured in Brave 159: a tab of a separate browser context (Target.createBrowserContext) is
  // not visible to the extension at all: chrome.tabs.get rejects its id ("No tab with id").
  await check('a tab the extension cannot see gets the message that its address cannot be read', async function () {
    const context = (await otr.send('Target.createBrowserContext', {})).result.browserContextId;
    const address = site('app.example.test', '/plain?context');
    await otr.send('Target.createTarget', { url: address, browserContextId: context });
    await sleep(1000);
    const page = await openManager(otr, 'incognito', { address: address });
    const contextId = await tabIdOf(otr, address);
    assert.match(await evaluate(otr, page.session, 'chrome.tabs.get(' + contextId + ').then(() => "visible", e => "ERR " + e.message)'), /^ERR No tab with id/, 'control: the tab is not visible to the extension');
    assert.equal(await evaluate(otr, page.session, 'document.body.dataset.state'), 'unsupported');
    assert.equal(await evaluate(otr, page.session, visibleText('#unsupported-text')), await evaluate(otr, page.session, 'chrome.i18n.getMessage("unsupportedNoUrl")'));
    assert.equal(await evaluate(otr, page.session, "document.getElementById('host').textContent"), '');
    await closeTarget(otr, page);
  });
} catch (error) {
  console.log('FAIL setup: ' + (error && error.stack ? error.stack : error));
  results.push('FAIL');
} finally {
  await stopBrowser();
  secure.close();
  rmSync(work, { recursive: true, force: true });
}
const passed = results.filter(function (r) { return r === 'PASS'; }).length;
console.log(passed + '/' + results.length + ' passed');
if (passed !== results.length) {
  exitCode = 1;
}
process.exit(exitCode);
