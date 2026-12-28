// Makes the Chrome Web Store images from the extension running in a headless Chromium-based
// browser: an example shop sets its cookies, the manager shows them, and the manager page is
// captured with the list and with the edit form. The copy of src that is loaded differs from src
// only in its manifest: the host patterns that "Allow access" would ask for are granted in it
// (a script cannot click the browser's dialog), and "tabs" finds the id of the shop's tab.
// No dependencies. Needs openssl in PATH.
// Run from the repository root:
//   node tools/make-store-images.mjs "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" [extra-output-dir]
// Writes store/screenshot-1-list.png, store/screenshot-2-edit.png, store/promo-small-440x280.png,
// and copies them to extra-output-dir when given.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BROWSER = process.argv[2];
if (!BROWSER) {
  console.error('usage: node tools/make-store-images.mjs <browser-path> [extra-output-dir]');
  process.exit(2);
}
const EXTRA = process.argv[3] === undefined ? null : resolve(process.argv[3]);
const work = mkdtempSync(join(tmpdir(), 'vk-cookie-manager-store-'));
const extension = join(work, 'extension');
cpSync(resolve('src'), extension, { recursive: true });
const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['*://shop.example.com/*', '*://example.com/*'];
manifest.permissions = manifest.permissions.concat(['tabs']);
writeFileSync(join(extension, 'manifest.json'), JSON.stringify(manifest));
mkdirSync('store', { recursive: true });

const certificate = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(work, 'key.pem'), '-out', join(work, 'cert.pem'),
  '-days', '1', '-subj', '/CN=shop.example.com', '-addext', 'subjectAltName=DNS:shop.example.com'], { encoding: 'utf8' });
if (certificate.status !== 0) {
  throw new Error('openssl failed: ' + certificate.stderr);
}

// Example cookies with made-up values. The persistent ones expire on day 28 at 18:00 local time,
// 2 and 4 months ahead (Brave 159 shortens these cookies to 180 days): day 28 cannot be read as a month in any date format, and no seconds.
const now = new Date();
const soon = new Date(now.getFullYear(), now.getMonth() + 2, 28, 18, 0, 0).toUTCString();
const later = new Date(now.getFullYear(), now.getMonth() + 4, 28, 18, 0, 0).toUTCString();
const SHOP_COOKIES = [
  'session=7f3c9a12e8b04d6f9e21c5a8b3d7f014; Secure; HttpOnly; SameSite=Lax; Path=/; Expires=' + soon,
  '__Host-csrf=Qm9va3MgYW5kIHRlYQ; Secure; SameSite=Strict; Path=/',
  'cart=3; Secure; SameSite=Lax; Path=/; Expires=' + soon,
  'theme=dark; Path=/; Expires=' + later,
  'recently_viewed=sku-1042%2Csku-2210; Path=/products; Expires=' + soon,
  'consent=essential-only; Domain=example.com; Secure; SameSite=Lax; Path=/; Expires=' + later,
  'lang=en; Domain=example.com; Path=/; Expires=' + later,
];
const shop = createSecureServer({ key: readFileSync(join(work, 'key.pem')), cert: readFileSync(join(work, 'cert.pem')) }, function (request, response) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': SHOP_COOKIES });
  response.end('<!doctype html><title>Example shop</title><body>Example shop</body>');
});
await new Promise(function (done) { shop.listen(0, '127.0.0.1', done); });
const SHOP_PORT = shop.address().port;

const images = {};
const web = createServer(function (request, response) {
  if (request.url.startsWith('/image/')) {
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(images[request.url.slice('/image/'.length)]);
    return;
  }
  if (request.url.startsWith('/brand/')) {
    const files = {
      '/brand/logotype.svg': ['src/images/logotype.svg', 'image/svg+xml'],
      '/brand/montserrat-900.woff2': ['src/fonts/montserrat-latin-900-normal.woff2', 'font/woff2'],
      '/brand/plex-400.woff2': ['src/fonts/ibm-plex-sans-latin-400-normal.woff2', 'font/woff2'],
      '/brand/plex-600.woff2': ['src/fonts/ibm-plex-sans-latin-600-normal.woff2', 'font/woff2'],
    };
    if (!Object.prototype.hasOwnProperty.call(files, request.url)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': files[request.url][1] });
    response.end(readFileSync(files[request.url][0]));
    return;
  }
  const fonts = '@font-face{font-family:"Montserrat";font-weight:900;font-display:block;src:url(/brand/montserrat-900.woff2) format("woff2")}'
    + '@font-face{font-family:"IBM Plex Sans";font-weight:400;font-display:block;src:url(/brand/plex-400.woff2) format("woff2")}'
    + '@font-face{font-family:"IBM Plex Sans";font-weight:600;font-display:block;src:url(/brand/plex-600.woff2) format("woff2")}';
  const frames = {
    '/list': ['list', 'Every cookie<br>of this site.', 'Including HttpOnly cookies and the cookies of the parent domain. Search, select, copy, export and import.'],
    '/edit': ['edit', 'Edit exactly<br>one cookie.', 'Value, domain, path, expiry, Secure, HttpOnly, SameSite. Deletes only the cookie you selected, also when several share a name.'],
  };
  if (Object.prototype.hasOwnProperty.call(frames, request.url)) {
    const [image, title, text] = frames[request.url];
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><head><style>${fonts}</style></head>
<body style="margin:0;width:1280px;height:800px;overflow:hidden;position:relative;background:#fef5e4;color:#171412;font-family:'IBM Plex Sans',system-ui,sans-serif">
<div style="position:absolute;left:56px;top:96px;width:400px;display:flex;flex-direction:column;gap:28px">
<img src="/brand/logotype.svg" style="width:180px;display:block">
<div style="font-family:Montserrat,sans-serif;font-weight:900;font-size:44px;line-height:1.06;letter-spacing:-0.02em;text-transform:uppercase">${title}</div>
<div style="font-size:21px;line-height:1.5">${text}</div>
<div style="font-size:18px;line-height:1.6;font-weight:600">Access only to sites you allow<br>No network access<br>No tracking, no telemetry<br>No stored data</div>
</div>
<div style="position:absolute;left:504px;top:120px;width:720px;height:560px;overflow:hidden;border-radius:16px;background:#ffffff;box-shadow:0 18px 50px rgba(23,20,18,0.25),0 0 0 1px rgba(23,20,18,0.12)">
<img src="/image/${image}" style="display:block;width:720px"></div>
</body></html>`);
    return;
  }
  if (request.url === '/tile') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><head><style>${fonts}</style></head>
<body style="margin:0;width:440px;height:280px;overflow:hidden;position:relative;background:#fef5e4;color:#171412;font-family:'IBM Plex Sans',system-ui,sans-serif">
<img src="/brand/logotype.svg" style="position:absolute;left:30px;top:32px;width:150px">
<div style="position:absolute;left:30px;top:70px;font-family:Montserrat,sans-serif;font-weight:900;font-size:38px;line-height:1.02;letter-spacing:-0.02em;text-transform:uppercase">Cookie<br>Manager</div>
<div style="position:absolute;left:30px;top:170px;width:230px;font-size:17px;line-height:1.4">The cookies of this site.<br>Nothing leaves your browser.</div>
<div style="position:absolute;left:280px;top:28px;width:140px;height:224px;overflow:hidden;border-radius:10px;background:#ffffff;box-shadow:0 8px 24px rgba(23,20,18,0.22),0 0 0 1px rgba(23,20,18,0.12)"><img src="/image/list" style="display:block;width:288px"></div>
</body></html>`);
    return;
  }
  response.writeHead(404);
  response.end();
});
await new Promise(function (done) { web.listen(0, '127.0.0.1', done); });
const WEB_PORT = web.address().port;

const sleep = function (ms) { return new Promise(function (done) { setTimeout(done, ms); }); };
let browser = null;

try {
  browser = spawn(BROWSER, [
    '--headless=new', '--user-data-dir=' + join(work, 'profile'), '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--window-size=1280,800', '--force-device-scale-factor=1',
    '--host-resolver-rules=MAP shop.example.com 127.0.0.1, MAP store.example 127.0.0.1', '--ignore-certificate-errors', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { LANGUAGE: 'en_US', LANG: 'en_US.UTF-8' }) });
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
  const loaded = await send('Extensions.loadUnpacked', { path: extension });
  if (loaded.error) {
    throw new Error('Extensions.loadUnpacked failed: ' + loaded.error.message);
  }
  const evaluate = async function (session, expression) {
    const reply = await send('Runtime.evaluate', { expression: expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
    if (reply.error) {
      throw new Error(reply.error.message);
    }
    if (reply.result.exceptionDetails) {
      throw new Error(reply.result.exceptionDetails.exception?.description || 'evaluation error');
    }
    return reply.result.result.value;
  };
  const waitFor = async function (session, expression, what) {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(session, expression).catch(function () { return false; })) {
        return;
      }
      await sleep(50);
    }
    throw new Error('timed out waiting for ' + what);
  };
  // Waits for the address itself: a new tab starts as about:blank, which is already complete.
  const open = async function (address) {
    const targetId = (await send('Target.createTarget', { url: address })).result.targetId;
    const session = (await send('Target.attachToTarget', { targetId: targetId, flatten: true })).result.sessionId;
    await waitFor(session, 'location.href === ' + JSON.stringify(address) + " && document.readyState === 'complete'", address);
    return { targetId: targetId, session: session };
  };
  const shot = async function (session, width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width: width, height: height, deviceScaleFactor: 1, mobile: false }, session);
    await evaluate(session, 'document.fonts.ready.then(() => Promise.all(Array.from(document.images).map(i => i.decode().catch(() => null))))');
    await sleep(300);
    const reply = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: width, height: height, scale: 1 } }, session);
    return Buffer.from(reply.result.data, 'base64');
  };

  const shopAddress = 'https://shop.example.com:' + SHOP_PORT + '/';
  await open(shopAddress);
  const base = 'chrome-extension://' + loaded.result.id + '/popup.html';
  const finder = await open(base + '?tab=0');
  const tabId = await evaluate(finder.session, '(async () => (await chrome.tabs.query({})).find(t => t.url === ' + JSON.stringify(shopAddress) + ').id)()');
  const manager = await open(base + '?tab=' + tabId);
  await waitFor(manager.session, "document.body.dataset.state === 'ready' && document.querySelectorAll('#rows tr').length === " + SHOP_COOKIES.length, 'the list of ' + SHOP_COOKIES.length + ' cookies');
  images.list = await shot(manager.session, 720, 560);
  await evaluate(manager.session, "Array.from(document.querySelectorAll('#rows tr')).find(r => r.textContent.includes('session')).click()");
  await waitFor(manager.session, "!document.getElementById('editor').hidden && document.getElementById('f-name').value === 'session'", 'the edit form');
  images.edit = await shot(manager.session, 720, 560);

  const outputs = {};
  outputs['screenshot-1-list.png'] = await shot((await open('http://store.example:' + WEB_PORT + '/list')).session, 1280, 800);
  outputs['screenshot-2-edit.png'] = await shot((await open('http://store.example:' + WEB_PORT + '/edit')).session, 1280, 800);
  outputs['promo-small-440x280.png'] = await shot((await open('http://store.example:' + WEB_PORT + '/tile')).session, 440, 280);
  for (const [output, data] of Object.entries(outputs)) {
    writeFileSync(join('store', output), data);
    console.log('store/' + output);
    if (EXTRA !== null) {
      mkdirSync(EXTRA, { recursive: true });
      writeFileSync(join(EXTRA, output), data);
    }
  }
} finally {
  if (browser !== null) {
    browser.kill('SIGTERM');
    await new Promise(function (done) { browser.once('exit', done); setTimeout(done, 5000); });
  }
  shop.close();
  web.close();
  rmSync(work, { recursive: true, force: true });
}
