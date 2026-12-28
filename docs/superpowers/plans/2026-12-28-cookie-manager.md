# Visual Kreasi Cookie Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Manifest V3 popup extension that lists, searches, selects, adds, edits, deletes, copies, imports and exports the cookies of the site in the current tab, with access granted per site.

**Architecture:** No background service worker. `popup.html` loads ES modules: pure logic (`domain.js`, `psl.js`, `cookie-format.js`, `cookie-import.js`) unit-tested with `node --test`, and browser-facing code (`cookie-store.js`, `access.js`, `popup.js`) tested end-to-end over CDP in headless Brave, Chrome and Edge 159.

**Tech Stack:** Plain JavaScript (ES2022 modules), HTML, CSS. Node 24.22.3 for tests and tools only. No npm dependencies. Public Suffix List as a generated data module.

**Spec:** `docs/design.md`

## Global Constraints

- Repository `~/Projects/visualkreasi/github/visualkreasi-cookie-manager`, branch `tian/feat/20261228-cookie-manager`, remote `git@github.com:visualkreasi/visualkreasi-cookie-manager.git`. Push only after Tian says so; push `main` first (an empty repo makes the first pushed branch the default).
- Commits: small (a few files), Bahasa Indonesia conventional commits (`feat: ...`, `test(e2e): ...`, `docs: ...`), author from git config, no attribution trailers of any kind. Stage paths explicitly, never `git add -A`.
- Names of files, functions, variables, keys: English. The forbidden-word list of the global rules (`~/.claude/CLAUDE.md`, "Nama berkas & jejak kerja") applies to every file, test cookie name and commit.
- Manifest: `"permissions": ["cookies", "activeTab"]`, `"optional_host_permissions": ["http://*/*", "https://*/*"]`, no `host_permissions`, no background, `"minimum_chrome_version"` decided in Task 3 from the official API reference, source cited in design.md.
- CSP `extension_pages`: `script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'`.
- No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `chrome.storage` in `src/` (enforced by `test/source-rules.test.js`).
- Every `chrome.cookies` call passes the tab's `storeId`.
- Popup size 720 × 560 CSS px. `src/theme.css` byte-identical to `visualkreasi-full-page-screenshot/src/theme.css`; fonts copied from there with their OFL texts.
- Icon: Visual Kreasi mark, background `#F17170`, mark `#171412`.
- Product name "Visual Kreasi Cookie Manager"; suggested shortcut `Alt+Shift+C`; version `1.0.0`; `_locales` `en` (default) and `id`.
- Import limits: 1,048,576 bytes of UTF-8 text, 1000 cookies.
- Measured facts go into `docs/design.md` with the browser version; nothing is claimed that no test or probe measured.
- Test browsers: `/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`. Logs in `~/Desktop/UAT_visualkreasi-cookie-manager/`.

## Review Focus

1. Internationalized host (`xn--` punycode in the URL, Unicode rules in the PSL) → registrable domain and access patterns correct. Test in Task 1.
2. Cookie value with HTML, `<script>`, quotes, emoji and 4,000 characters → shown as text, cut with an ellipsis, edit round trip byte-identical. Tests in Tasks 4 and 5.
3. Import text with UTF-8 BOM, CRLF line ends, trailing blank lines, comment lines → parsed as without them. Test in Task 2.
4. The tab goes to another site while the manager is open (tab mode) → no write for the old host; the view reloads for the new host. Test in Task 5.
5. Several cookies with the same name on different domain/path/partition → select, edit and delete act on exactly one, keyed by `cookieKey`. Tests in Tasks 4 and 5.

---

### Task 1: Repository base, Public Suffix List and domain logic

**Files:**
- Create: `package.json` (sibling shape: `"type": "module"`, `"engines": {"node": "24.22.3"}`, `"scripts": {"test": "node --test test/*.test.js"}`), `.gitignore` (same as sibling), `LICENSE` (MIT, Visual Kreasi, 2026)
- Create: `tools/update-psl.mjs`, `src/psl.js` (generated), `src/domain.js`
- Test: `test/domain.test.js`, `test/source-rules.test.js`

**Interfaces:**
- Produces (`src/psl.js`): `export const PSL_SOURCE = { commit: string, sha256: string }`, `export const PSL_RULES = string[]` (lowercase ASCII, `*.` and `!` prefixes kept, sorted, unique).
- Produces (`src/domain.js`):
  - `makeRules(list: string[]) -> { exact: Set<string>, wildcard: Set<string>, exception: Set<string> }`
  - `isIpAddress(host: string) -> boolean` (IPv4 dotted; IPv6 in brackets as `URL.hostname` gives it)
  - `registrableDomain(host: string, rules) -> string | null` (null for IPs, single labels, hosts that are a public suffix)
  - `cookieDomains(host: string, rules) -> string[]` (host first, then each parent down to the registrable domain; `[host]` when registrable is null)
  - `siteOf(url: string, rules) -> string | null` (`scheme://registrableDomain`, or `scheme://host` when null; null for non-http(s))
  - `cookieBelongsToHost(cookie: {domain: string, hostOnly: boolean}, host: string, rules) -> boolean`
  - `cookieKey(cookie) -> string` = `name|domain|path|(partitionKey?.topLevelSite ?? '')|storeId`

- [ ] **Step 1: Write `tools/update-psl.mjs`**: `node tools/update-psl.mjs <commit-40-hex> <sha256-64-hex>` downloads `https://raw.githubusercontent.com/publicsuffix/list/<commit>/public_suffix_list.dat`; exits 1 with `src/psl.js` untouched unless the SHA-256 of the bytes equals the argument; keeps ICANN and PRIVATE sections; drops comments and blank lines; converts each rule label by label with `node:url` `domainToASCII` (keeping `*` and `!`), exits 1 on an empty conversion; writes `src/psl.js` with a header comment naming commit, sha256 and MPL-2.0. Use the newest commit of `publicsuffix/list` `main` (`gh api repos/publicsuffix/list/commits/main --jq .sha`), sha256 from `curl -sL <raw url> | shasum -a 256`. Verify: a wrong sha256 → exit 1 and `git status --porcelain src/psl.js` empty; the right one → file contains `"com"`, `"go.id"`, `"github.io"`, `"*.ck"`, `"!www.ck"`.

- [ ] **Step 2: Write failing tests** (`R = makeRules(PSL_RULES)`):

```js
assert.equal(registrableDomain('app.example.com', R), 'example.com');
assert.equal(registrableDomain('x.example.go.id', R), 'example.go.id');
assert.equal(registrableDomain('foo.github.io', R), 'foo.github.io');
assert.equal(registrableDomain('github.io', R), null);
assert.equal(registrableDomain('www.ck', R), 'www.ck');
assert.equal(registrableDomain('a.b.ck', R), 'a.b.ck');
assert.equal(registrableDomain('app.example.test', R), 'example.test');
assert.equal(registrableDomain('www.xn--bcher-kva.example', R), 'xn--bcher-kva.example');
assert.equal(registrableDomain('APP.Example.COM.', R), 'example.com');
assert.equal(registrableDomain('localhost', R), null);
assert.equal(registrableDomain('192.168.1.10', R), null);
assert.equal(registrableDomain('[::1]', R), null);
assert.deepEqual(cookieDomains('a.b.example.com', R), ['a.b.example.com', 'b.example.com', 'example.com']);
assert.deepEqual(cookieDomains('x.example.go.id', R), ['x.example.go.id', 'example.go.id']);
assert.deepEqual(cookieDomains('localhost', R), ['localhost']);
assert.deepEqual(cookieDomains('go.id', R), ['go.id']);
assert.equal(siteOf('https://app.example.com:8443/x', R), 'https://example.com');
assert.equal(siteOf('http://localhost:3000/', R), 'http://localhost');
assert.equal(siteOf('chrome://settings', R), null);
assert.equal(cookieBelongsToHost({ domain: 'app.example.test', hostOnly: true }, 'app.example.test', R), true);
assert.equal(cookieBelongsToHost({ domain: '.app.example.test', hostOnly: false }, 'app.example.test', R), true);
assert.equal(cookieBelongsToHost({ domain: '.example.test', hostOnly: false }, 'app.example.test', R), true);
assert.equal(cookieBelongsToHost({ domain: 'example.test', hostOnly: true }, 'app.example.test', R), false);
assert.equal(cookieBelongsToHost({ domain: 'sub.app.example.test', hostOnly: true }, 'app.example.test', R), false);
assert.equal(cookieBelongsToHost({ domain: '.other.example.test', hostOnly: false }, 'app.example.test', R), false);
assert.equal(cookieBelongsToHost({ domain: '.ample.test', hostOnly: false }, 'example.test', R), false);
```

`test/source-rules.test.js`: scans every `.js` and `.html` file under `src/` for the forbidden calls of Global Constraints and asserts none; control: the same scan function finds `innerHTML` in a string.

- [ ] **Step 3: Run** `npm test` → FAIL (`src/domain.js` missing).
- [ ] **Step 4: Implement `src/domain.js`**: lowercase, strip one trailing dot; PSL algorithm (exception rule wins; else longest of exact/wildcard match; default rule `*`); registrable = public suffix + one label.
- [ ] **Step 5: Run** `npm test` → PASS, exit 0.
- [ ] **Step 6: Commit** `chore: dasar repo dan alat Public Suffix List` (package.json, .gitignore, LICENSE, tools/update-psl.mjs, src/psl.js); `feat: logika domain cookie per situs` (src/domain.js, test/domain.test.js, test/source-rules.test.js).

### Task 2: Export formats and import parsing

**Files:**
- Create: `src/cookie-format.js`, `src/cookie-import.js`
- Test: `test/cookie-format.test.js`, `test/cookie-import.test.js`

**Interfaces:**
- Consumes: `cookieBelongsToHost`, `registrableDomain` (Task 1).
- Produces (`src/cookie-format.js`):
  - `toJson(cookies) -> string`: `JSON.stringify(array, null, 2) + '\n'`, each object with exactly the keys `name, value, domain, hostOnly, path, secure, httpOnly, sameSite, session`, then `expirationDate` only when not session, then `partitionKey` only when present.
  - `toNetscape(cookies) -> { text: string, excludedPartitioned: number }`: first line `# Netscape HTTP Cookie File`; per cookie `(#HttpOnly_ when httpOnly)domain\t(TRUE when !hostOnly, else FALSE)\tpath\t(TRUE|FALSE secure)\t(session ? 0 : Math.floor(expirationDate))\tname\tvalue`; domain cookies with a leading dot; partitioned cookies left out and counted; lines end `\n`.
  - `toHeader(cookies) -> string`: `name=value` joined by `'; '`, path length descending, then name ascending (code-unit order).
  - `exportFileName(host, date: Date, extension: 'json' | 'txt') -> string`: `cookies-<host without ':' '[' ']'>-<yyyymmdd-hhmmss local>.<extension>`.
- Produces (`src/cookie-import.js`):
  - `parseImport(text, host, rules, nowSeconds) -> { format: 'json' | 'netscape', cookies: SetDetails[], skipped: { entry: number, reason: SkipReason }[] } | { error: 'too-large' | 'too-many' | 'unknown-format' | 'invalid-json' }`
  - `SetDetails` = `{ name, value, domain?: string (no leading dot; absent = host-only), hostOnly, path, secure, httpOnly, sameSite, expirationDate?: number, partitionKey?: object }` (`url` and `storeId` are added by `cookie-store.js`).
  - `SkipReason` = `'foreign-domain' | 'expired' | 'invalid-line' | 'invalid-name' | 'invalid-value' | 'invalid-domain' | 'invalid-path' | 'invalid-flag' | 'invalid-same-site' | 'invalid-expiration' | 'invalid-partition'`; `entry` 1-based (array position, or line number for cookies.txt). A cookies.txt line with a field count other than 7 → `invalid-line`.
  - Format detection: after stripping a BOM and leading whitespace, first char `[` → JSON; else cookies.txt when at least one non-comment, non-blank line has 7 tab-separated fields; else `unknown-format`. `#HttpOnly_` lines are data, other `#` lines comments.

- [ ] **Step 1: Write failing tests.** Format: `toJson` of one host-only session cookie and one domain cookie with expiry equals a literal string; `toNetscape` of an HttpOnly domain cookie gives the line `#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\tabc`; a partitioned cookie gives `excludedPartitioned: 1` and no line; `toHeader` puts `/a/b` before `/a` before `/`; `exportFileName('app.example.com', new Date(2026, 11, 28, 9, 5, 7), 'json') === 'cookies-app.example.com-20261228-090507.json'`; `exportFileName('[::1]', …)` has no brackets. Round trips: `parseImport(toJson(list))` and `parseImport(toNetscape(list).text)` return SetDetails equal to the list (Netscape: expiry floored, sameSite `unspecified`).
  Import, host `app.example.com`, `now = 1800000000`, one case per design.md "Import normalisation" rule: `"LAX"` → `lax`; `null` → `unspecified`; `"none"` → `invalid-same-site`; `".example.com"` → domain cookie `example.com`; `"example.com"` + `hostOnly:false` → domain cookie; `"app.example.com"` without hostOnly → host-only; path missing → `/`; `session:true` with expirationDate → session; `expirationDate:"1"` → `invalid-expiration`; `secure:"true"` → `invalid-flag`; `name: 5` → `invalid-name`; `storeId`/`id` ignored; `"evil.com"` and `".com"` → `foreign-domain`; expiry 1700000000 → `expired`; 1,048,577 bytes → `too-large`; 1001 entries → `too-many`; `[` → `invalid-json`; `{}` → `invalid-json`; `hello` → `unknown-format`; cookies.txt line with 6 fields → `invalid-line`; BOM + CRLF + trailing blank lines + comment lines → same result as the clean text.
- [ ] **Step 2: Run** `npm test` → FAIL.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** `npm test` → PASS, exit 0.
- [ ] **Step 5: Commit** `feat: format export JSON, cookies.txt dan header Cookie` (cookie-format.js + test); `feat: parsing import dengan validasi per field` (cookie-import.js + test).

### Task 3: Extension shell, access flow and e2e harness

**Files:**
- Create: `src/manifest.json`, `src/popup.html`, `src/popup.css`, `src/popup.js`, `src/access.js`, `src/theme.css` (copy), `src/fonts/*` (4 WOFF2 + 2 OFL, copy), `src/images/logotype.svg` (copy), `src/images/mark.svg` (colors per Global Constraints), `src/icons/default-{16,32,48,128}.png`, `tools/make-icons.mjs` (copy of sibling), `src/_locales/en/messages.json`, `src/_locales/id/messages.json`, `NOTICE.md` (brand + fonts sections as sibling)
- Test: `test/e2e.mjs`

**Interfaces:**
- Consumes: `cookieDomains`, `siteOf`, `makeRules`, `PSL_RULES`.
- Produces (`src/access.js`):
  - `accessPatterns(host, rules) -> string[]` = `cookieDomains(host, rules).map(d => '*://' + d + '/*')`
  - `hasAccess(host, rules) -> Promise<boolean>` (`permissions.contains`)
  - `requestAccess(host, rules) -> Promise<boolean>` (called inside the click handler with no `await` before it)
  - `sitesLosingAccess(host, rules) -> Promise<string[]>`: hosts of granted origins (from `permissions.getAll`) other than this host's own patterns, whose own `accessPatterns` share at least one pattern with this host's — computed from the granted origin list, sorted
  - `removeAccess(patterns: string[]) -> Promise<boolean>`
- Produces (`src/popup.js`): `resolveTab() -> Promise<{ id, url, host, storeId } | { unsupported: 'scheme' | 'no-url' }>` — `?tab=<id>` (digits only, else ignored) → `tabs.get`; otherwise `tabs.query({active: true, currentWindow: true})`; `storeId` = the store from `cookies.getAllCookieStores()` whose `tabIds` include the id. `document.body.dataset.state` ∈ `unsupported | no-access | ready | host-changed`, `document.body.dataset.readyMs` = `performance.now()` at the first `ready` render, `document.body.dataset.renders` = render counter.
- Produces (`test/e2e.mjs`): `node test/e2e.mjs <browser> [source-dir]`; prints `PASS <name>`, `FAIL <name>: <message>`, `N/A <name> (<reason>)`, and `<passed>/<total> passed`; exit 1 on any FAIL. Loading over `--remote-debugging-pipe` with `Extensions.loadUnpacked` (as the sibling's `startBrowser`). HTTPS server with an openssl certificate for `example.test, app.example.test, sub.app.example.test, other.example.test, third.test`, plain HTTP server, `--host-resolver-rules=MAP *.test 127.0.0.1`, `--ignore-certificate-errors`. Copies: "test" = src + `host_permissions: ["*://app.example.test/*", "*://example.test/*"]`; "unchanged" = src; "no-active-tab" = unchanged without `activeTab`; "shared" = src + `host_permissions` for `app.example.test`, `example.test`, `other.example.test`. The manager is opened as `popup.html?tab=<id>` in a new tab.

- [ ] **Step 1: Minimum Chrome version** from the official `chrome.cookies` reference (the `partitionKey` field and `hasCrossSiteAncestor`) and the `optional_host_permissions` manifest key; take the highest; write the source URLs in design.md.
- [ ] **Step 2: Write e2e checks (failing)**: unchanged copy, tab `https://app.example.test/` → state `no-access` and the shown domains exactly `app.example.test`, `example.test`; test copy → `ready`; `chrome://version` → `unsupported`; a `file://` page → `unsupported`; "no-active-tab" copy, measured from the manager page, `tabs.get(id).url` → recorded (expected `undefined`, the reason for `activeTab` in design.md; the check asserts the recorded value is what design.md says); "shared" copy, host `other.example.test`, Remove access confirmation names exactly `app.example.test`; no network: `fetch` from the manager page to the HTTPS server rejects and the server log gets no request, while the web page's own fetch succeeds (control).
- [ ] **Step 3: Run** `node test/e2e.mjs "<Brave>"` → FAIL.
- [ ] **Step 4: Implement** manifest, popup shell (host, states, Grant access, Remove access with inline confirmation listing `sitesLosingAccess`, Sites with access list with a remove button each), access.js, locales (all visible text via `chrome.i18n.getMessage`; `lang` and `dir` from `@@ui_locale` and `@@bidi_dir`), icons with `node tools/make-icons.mjs "<Brave>"`.
- [ ] **Step 5: Run** e2e → PASS; `npm test` → PASS.
- [ ] **Step 6: Commit** `feat: manifest dan aset tema Visual Kreasi` (manifest, theme, fonts, images, icons, make-icons, NOTICE.md); `feat: popup dengan alur izin per situs` (popup.*, access.js, _locales); `test(e2e): harness dan uji izin per situs`; `docs: versi Chrome minimum dan alasan activeTab`.

### Task 4: Cookie list, search, select, live refresh

**Files:**
- Create: `src/cookie-store.js`
- Modify: `src/popup.js`, `src/popup.html`, `src/popup.css`, `src/_locales/*/messages.json`, `test/e2e.mjs`

**Interfaces:**
- Consumes: `cookieBelongsToHost`, `siteOf`, `registrableDomain`, `cookieKey`.
- Produces (`src/cookie-store.js`):
  - `listCookies(tab, rules) -> Promise<Cookie[]>`: union of `cookies.getAll({domain: registrableDomain(host) ?? host, storeId})` and the same with `partitionKey: {}`, deduplicated by `cookieKey`; kept when `cookieBelongsToHost` and (no `partitionKey`, or `partitionKey.topLevelSite === siteOf(tab.url)`); sorted by domain without leading dot, path, name (code-unit order).
  - `cookieUrl(c: {domain, path, secure}) -> string` = `(secure ? 'https' : 'http') + '://' + domain without leading dot + path`
  - `watchCookies(tab, rules, onChange) -> () => void`: `cookies.onChanged`; ignores cookies that do not belong to the host; coalesced with `requestAnimationFrame`; returns the unsubscribe function.

- [ ] **Step 1: Write e2e checks (failing).** The server sets on `app.example.test`: `hostonly`; `parent` (Domain=example.test); `deep` (Path=/admin); `appdomain` (Domain=app.example.test); `http_only` (HttpOnly); `dup` on `/`, `dup` on `/admin`, `dup` with Domain=example.test; `xss` = `<img src=x onerror=alert(1)>"'😀` followed by 4,000 `a` (sent percent-encoded where the header requires it; the test compares with the value `Storage.getCookies` reports); `selfpart` (Secure; SameSite=None; Partitioned). On `example.test`: `parentonly`. On `other.example.test`: `otheronly`. On `sub.app.example.test`: `subonly`. A `third.test` frame in `app.example.test` sets `thirdpart` (Partitioned). Checks: row names/domains exactly `appdomain, deep, dup×3, hostonly, http_only, parent, selfpart (only where the browser stored it), xss`; none of `parentonly, otheronly, subonly, thirdpart`; the `xss` value cell holds one text node equal to the stored value and the document has 0 `img` elements; that cell has `scrollWidth > clientWidth` and `text-overflow: ellipsis`; search `dup` → 3 rows; search `ADMIN` → `deep` and one `dup`; select all with search `dup` selects 3, clearing the search keeps exactly those 3 selected; `document.cookie = 'live=1'` in the page → row appears within 1 s; a cookie set on `other.example.test` leaves `renders` unchanged after 1 s; `selfpart` row has the Partitioned flag where `Storage.getCookies` has it, else print `N/A`.
- [ ] **Step 2: Run** e2e → FAIL.
- [ ] **Step 3: Implement** `cookie-store.js` and the table (columns per design.md; expires `new Date(seconds * 1000).toLocaleString()` or "Session"; value with `textContent`).
- [ ] **Step 4: Run** e2e and `npm test` → PASS.
- [ ] **Step 5: Commit** `feat: daftar cookie situs, cari dan pilih` (cookie-store.js, popup.*, locales); `test(e2e): daftar, cari, pilih, refresh otomatis`.

### Task 5: Add, edit, delete

**Files:** Modify `src/cookie-store.js`, `src/popup.js`, `src/popup.html`, `src/popup.css`, `src/_locales/*`, `test/e2e.mjs`.

**Interfaces:**
- Produces (`src/cookie-store.js`):
  - `saveCookie(tab, old: Cookie | null, details: SetDetails) -> Promise<{ ok: true, cookie: Cookie } | { ok: false, error: string }>`: `cookies.set({...details, url: cookieUrl(...), storeId})` (domain omitted when host-only, expirationDate omitted when session); when `old` is given and its `cookieKey` differs from the result's, removes `old` only after `set` returned a cookie; `error` = the browser's message, or the localized "The browser refused this cookie" when `set` returns null.
  - `removeCookies(tab, cookies) -> Promise<{ removed: number, failed: { key: string, error: string }[] }>`
  - `sameHost(tab) -> Promise<boolean>`: re-reads `tabs.get(tab.id).url` and compares the host; every write (save, delete, import) calls it first; on false the state becomes `host-changed`, nothing is written, and the view reloads for the new host.

- [ ] **Step 1: Write e2e checks (failing):** add host-only session `made` → row appears and `Storage.getCookies` shows it with no expiry; open `xss`, save unchanged → stored value byte-identical; change `deep` value → same key, new value; rename `hostonly` → `renamed` exists, `hostonly` gone; change `parent` path to `/x` → new on `/x`, old on `/` gone; SameSite None without Secure → error shown, store identical before/after; `__Host-x` with a Domain → error, nothing written; edit `dup` on `/admin` → only it changes; delete 2 selected → inline confirmation; Cancel → nothing removed; Confirm → both gone, others unchanged; tab navigated to `https://other.example.test/` before Save → store unchanged for `app.example.test`, state `host-changed`, then the view shows `other.example.test`; edit `selfpart` (where stored) → `partitionKey` unchanged.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the form per design.md "Edit and add": domain select = "Host only" + `cookieDomains(host)`; expires `datetime-local` with `step="1"` in local time; a note "the old cookie will be deleted" when the key would change.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: tambah, edit dan hapus cookie`; `test(e2e): tambah, edit, ganti nama, hapus`.

### Task 6: Copy and export

**Files:** Modify `src/popup.js`, `src/popup.html`, `src/_locales/*`, `test/e2e.mjs`.

**Interfaces:** Consumes `toJson`, `toNetscape`, `toHeader`, `exportFileName`, `listCookies`. Header copy uses `cookies.getAll({url: tab.url, storeId})` filtered like `listCookies`.

- [ ] **Step 1: Write e2e checks (failing)** (clipboard granted with `Browser.grantPermissions` for the extension origin; expected texts computed in Node by importing `src/cookie-format.js`): copy value of `xss` → clipboard equals the stored value; copy 2 selected as JSON → equals `toJson` of those 2; as cookies.txt → equals `toNetscape(...).text`; header for `https://app.example.test/` → contains `parent=` and `hostonly=`, not `deep=`; export JSON with nothing selected → file name matches `^cookies-app\.example\.test-\d{8}-\d{6}\.json$` and content equals `toJson` of all rows; export cookies.txt with `selfpart` present → message says 1 left out (N/A where not stored); the session warning appears on each export click.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: copy dan export cookie`; `test(e2e): copy dan export`.

### Task 7: Import

**Files:** Modify `src/popup.js`, `src/popup.html`, `src/popup.css`, `src/_locales/*`, `test/e2e.mjs`.

**Interfaces:** Consumes `parseImport`, `saveCookie`, `sameHost`, `listCookies`. After writing, entries refused by `saveCookie` are listed with reason `refused` and the browser's message.

- [ ] **Step 1: Write e2e checks (failing):** paste JSON with 3 valid (one with the key of `hostonly`), 1 on `evil.com`, 1 expired → preview: 3 to write, 1 replaces, 2 skipped with reasons in the UI language; store unchanged before Import; after Import the 3 exist; file import with `DOM.setFileInputFiles` of a cookies.txt with BOM + CRLF → same result as pasting; 1,048,577-byte file → too-large message, nothing written; an entry `__Host-x` with a Domain → listed as refused after Import, the others written.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: import cookie dengan pratinjau`; `test(e2e): import JSON dan cookies.txt`.

### Task 8: Real popup, other browsers, mutation controls, look

**Files:** Modify `test/e2e.mjs`, `docs/design.md`; Create `test/mutations.mjs`.

- [ ] **Step 1: Real popup in headless:** unchanged copy; wait until the page's `location.href` equals the test address; send `Alt+Shift+C` with `Input.dispatchKeyEvent`; look for a target with URL `chrome-extension://<id>/popup.html` (no `?tab`). Write in design.md whether headless opens it; when it does, assert state `no-access` and the shown domains there.
- [ ] **Step 2: Contrast:** the sibling e2e contrast function (its `test/e2e.mjs` line 1052) on the manager in states `no-access`, `ready`, edit form, import preview → no text below 4.5:1.
- [ ] **Step 3: Readiness time:** print `readyMs` with 30 and with 180 cookies on the host, per browser; write the numbers in design.md.
- [ ] **Step 4: `test/mutations.mjs <browser>`**: for each mutation: copy src to a temp dir, apply one string replacement, assert the copy differs (`diff -r` exit 1), run `node test/e2e.mjs <browser> <copy>`, assert exit 1 and the named check in the FAIL lines. Mutations: `cookieBelongsToHost` returns `true`; partition filter removed; value cell builds an `img` element from the value (XSS check must fail); remove-old before set; `sameHost` returns `true`; header order reversed; `foreign-domain` check removed in import; `storeId` omitted from `getAll`; CSP `connect-src *`; `--color-ink-soft: #8a8178` (contrast check must fail).
- [ ] **Step 5: Run** e2e and mutations in Brave, Chrome, Edge; save logs `~/Desktop/UAT_visualkreasi-cookie-manager/e2e-<browser>-<yyyymmdd-hhmm>.log` and `mutations-<browser>-….log`. All PASS; N/A allowed only for `selfpart`/`thirdpart` partition checks in a browser whose store lacks them.
- [ ] **Step 6: Incognito:** try a headless incognito tab with the extension allowed in incognito via CDP; if an incognito tab's store can be asserted (list shows only incognito cookies), add the check; otherwise write in design.md that Tian checks it by hand (Task 9 checklist).
- [ ] **Step 7: Commit** `test(e2e): popup asli, kontras, waktu siap`; `test: kontrol mutasi`; `docs: hasil ukur di Brave, Chrome dan Edge`.

### Task 9: Documents, store, packaging, Tian's real-click check

**Files:** Create `README.md`, `PRIVACY.md`, `store/listing.md`, `tools/make-store-images.mjs` (adapted from sibling), `tools/package.sh` (sibling, ZIP name changed); Modify `NOTICE.md` (Public Suffix List, MPL-2.0, commit + sha256), `docs/design.md`.

- [ ] **Step 1:** README (what it does, each permission and why, how to test, manual check list), PRIVACY (nothing collected or sent, no storage, access per site, export files contain login sessions), listing text. Run the forbidden-word scan of the global rules over the repository → no hits.
- [ ] **Step 2:** `bash tools/package.sh` → ZIP; unzip into a temp dir; `node test/e2e.mjs "<Brave>" <unzipped>` → all PASS.
- [ ] **Step 3: Tian's manual check in real Brave** (list in README, handed to Tian): load unpacked; on a real site, click the icon → Grant access dialog lists the shown domains; HttpOnly cookies are listed; Import with the file chooser keeps the popup open and imports; Export downloads from the popup; Copy works; Remove access works; an incognito tab (extension allowed in incognito) shows only incognito cookies. If the file chooser or the download fails from the popup, that action opens `popup.html?tab=<id>` in a tab (design.md rule), and the check repeats.
- [ ] **Step 4: Commit** `docs: README, privasi, catatan lisensi PSL`; `chore: listing store, gambar store, paket ZIP`.
