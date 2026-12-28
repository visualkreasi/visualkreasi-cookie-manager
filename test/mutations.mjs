// Mutation controls: proves that the browser test catches broken code. For each mutation, src is
// copied, one exact piece of text is replaced, the copy is checked to differ from src, and
// test/e2e.mjs runs on the copy. The mutation passes when the test exits with 1 and the named
// check is among the FAIL lines.
// Run: node test/mutations.mjs <browser-path>
import { spawnSync } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BROWSER = process.argv[2];
if (!BROWSER) {
  console.error('usage: node test/mutations.mjs <browser-path>');
  process.exit(2);
}

// file (in src), text to find (must occur exactly once), replacement, start of the check that
// must fail. needsThirdParty: the check can only fail in a browser that stores the host's cookie
// partitioned under another site (the e2e prints whether it did).
const MUTATIONS = [
  { file: 'domain.js', find: 'export function cookieBelongsToHost(cookie, host, rules) {', replace: 'export function cookieBelongsToHost(cookie, host, rules) {\n  return true;', check: 'list: cookies of other hosts' },
  { file: 'cookie-store.js', find: 'return cookie.partitionKey.topLevelSite === siteOf(tab.url, rules);', replace: 'return true;', check: 'list: a cookie of the host partitioned under another site', needsThirdParty: true },
  { file: 'popup.js', find: "cell('value', cookie.value)", replace: "(function () { const c = cell('value', ''); const i = document.createElement('img'); i.alt = cookie.value; c.append(i); return c; })()", check: 'list: a value with HTML' },
  { file: 'domain.js', find: "return cookie.name + '|' + cookie.domain + '|' + cookie.path + '|' + partition + '|' + cookie.storeId;", replace: 'return cookie.name;', check: 'edit: of three cookies named dup' },
  { file: 'cookie-store.js', find: "  await chrome.cookies.set(setArguments(tab, details)).catch(function (error) {\n    message = error && error.message ? error.message : String(error);\n  });\n  if (await exists(tab, cookie)) {", replace: "  await chrome.cookies.remove({ url: cookieUrl(cookie), name: cookie.name, storeId: tab.storeId }).catch(function (error) {\n    message = error && error.message ? error.message : String(error);\n  });\n  if (await exists(tab, cookie)) {", check: 'delete: of three cookies named dup, only the selected one' },
  { file: 'cookie-store.js', find: "value: cookie.name === '' ? 'x' : '',", replace: "value: '',", check: 'delete: a cookie with an empty name' },
  { file: 'popup.js', find: 'const domains = registrableDomain(host, RULES) === null ? [] : cookieDomains(host, RULES);', replace: 'const domains = cookieDomains(host, RULES);', check: 'edit: on a host without registrable domain' },
  { file: 'cookie-store.js', find: 'if (old !== null && cookieKey(old) !== cookieKey(written)) {', replace: 'if (old !== null) {', check: 'edit: changing the value keeps the same cookie' },
  { file: 'cookie-store.js', find: 'export async function sameHost(tab) {', replace: 'export async function sameHost(tab) {\n  return true;', check: 'host changed' },
  { file: 'popup.js', find: 'chrome.cookies.getAll({ url: tab.url, storeId: tab.storeId })', replace: 'chrome.cookies.getAll({ domain: tab.host, storeId: tab.storeId })', check: 'copy: Cookie header' },
  { file: 'cookie-import.js', find: "  if (!cookieBelongsToHost({ domain: domain.domain, hostOnly: hostOnly }, host, rules)) {\n    return { reason: 'foreign-domain' };\n  }\n  let path = '/';", replace: "  let path = '/';", check: 'import: pasted JSON preview' },
  { file: 'manifest.json', find: "connect-src 'self'", replace: 'connect-src *', check: 'no network' },
  { file: 'theme.css', find: '--color-ink-soft: #5c544c;', replace: '--color-ink-soft: #8a8178;', check: 'look: every visible text' },
  { file: 'popup.js', find: "const STORE_HOSTS = ['chromewebstore.google.com', 'microsoftedge.microsoft.com'];", replace: 'const STORE_HOSTS = [];', check: 'unsupported: the extension store' },
  { file: 'popup.js', find: "copyText(toJson(chosen), chosen.length === 1 ? chrome.i18n.getMessage('copiedCookiesOne') : chrome.i18n.getMessage('copiedCookies', [String(chosen.length)]));", replace: "copyText(toJson(chosen), chrome.i18n.getMessage('copiedCookies', [String(chosen.length)]));", check: 'copy: one cookie says' },
  { file: 'popup.js', find: '  node.title = text;\n', replace: '', check: 'list: every cell shows its full text' },
  { file: 'popup.js', find: "return { unsupported: 'no-store' };", replace: "return { unsupported: 'no-url' };", check: 'unsupported: a tab that no cookie store lists' },
  { file: 'popup.js', find: "document.documentElement.lang = chrome.i18n.getMessage('textLanguage');", replace: "document.documentElement.lang = chrome.i18n.getMessage('@@ui_locale').replace('_', '-');", check: 'language' },
  { file: 'manifest.json', find: '"*://*/*"', replace: '"http://*/*",\n    "https://*/*"', check: 'no access: the grant request is accepted' },
  { file: 'manifest.json', find: '"cookies",\n    "activeTab"', replace: '"cookies"', check: 'real popup' },
];

const source = resolve('src');
let failures = 0;
for (const mutation of MUTATIONS) {
  const work = mkdtempSync(join(tmpdir(), 'vk-cookie-manager-mutation-'));
  const copy = join(work, 'src');
  cpSync(source, copy, { recursive: true });
  const path = join(copy, mutation.file);
  const text = readFileSync(path, 'utf8');
  const count = text.split(mutation.find).length - 1;
  if (count !== 1) {
    console.log('FAIL ' + mutation.file + ': the text to replace occurs ' + count + ' times: ' + mutation.find.split('\n')[0]);
    failures += 1;
    rmSync(work, { recursive: true, force: true });
    continue;
  }
  writeFileSync(path, text.replace(mutation.find, mutation.replace));
  const differs = spawnSync('diff', ['-r', source, copy], { encoding: 'utf8' });
  if (differs.status !== 1) {
    console.log('FAIL ' + mutation.file + ': the copy does not differ from src (diff exit ' + differs.status + ')');
    failures += 1;
    rmSync(work, { recursive: true, force: true });
    continue;
  }
  const run = spawnSync(process.execPath, ['test/e2e.mjs', BROWSER, copy], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = run.stdout.split('\n');
  const failed = lines.filter(function (line) { return line.startsWith('FAIL ' + mutation.check); });
  const thirdPartyStored = lines.some(function (line) { return line.includes('cross-site partitioned cookie of the host stored'); });
  const label = mutation.file + ' → "' + mutation.check + '"';
  if (mutation.needsThirdParty === true && !thirdPartyStored) {
    console.log('N/A ' + label + ' (this browser did not store the cross-site partitioned cookie)');
  } else if (run.status === 1 && failed.length > 0) {
    console.log('PASS ' + label + ' (caught; ' + lines.filter(function (line) { return line.startsWith('FAIL'); }).length + ' FAIL lines)');
  } else {
    console.log('FAIL ' + label + ' (not caught: exit ' + run.status + ', ' + (lines.find(function (line) { return / passed$/.test(line); }) || 'no summary') + ')');
    failures += 1;
  }
  rmSync(work, { recursive: true, force: true });
}
console.log((MUTATIONS.length - failures) + '/' + MUTATIONS.length + ' mutations handled');
process.exit(failures === 0 ? 0 : 1);
