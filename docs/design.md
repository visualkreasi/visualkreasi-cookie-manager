# Visual Kreasi Cookie Manager design

## Goal

A person views, searches, selects, adds, edits, deletes, copies, imports and exports the cookies of
the website open in the current tab, with an extension they can trust: no network, no tracking,
no stored data, no access to a website before the person grants it for that website, no code
dependencies, little work for the browser. Published by Visual Kreasi (third extension after
Visual Kreasi Env Marker and Visual Kreasi Full Page Screenshot), for many people worldwide.

Why: Tian does not trust the existing cookie extensions. Success = every behaviour below is
proven by an automated browser test in Brave, Google Chrome and Microsoft Edge, and by Tian's
own clicks in Brave.

## Not goals

- Cookies of other websites than the one in the current tab: no "all cookies in the browser"
  view, no export of the whole browser.
- Cookies of third-party frames embedded in the page (they belong to other hosts and would need
  access to those hosts).
- localStorage, sessionStorage, IndexedDB, cache.
- Blocking, protecting or auto-deleting cookies by rule, syncing, profiles of saved cookie sets.
- Firefox (this version).

## Anti-goals (a failure even if it works)

- Any outgoing network request, analytics or error reporting.
- Host access to all websites at install, or access the person did not grant.
- Any cookie written, changed or deleted without an explicit action of the person.
- Showing a cookie that does not belong to the site, or hiding one that does.
- Rendering cookie data as HTML (cookie values are attacker-controlled text).

## Measured facts this design rests on

Probes in `~/Desktop/UAT_visualkreasi-cookie-manager/probe/` (headless Brave 159 and Google
Chrome 159, 2026-12-28):

1. `cookies` + `activeTab` without host permissions: every `chrome.cookies` call is refused
   ("No host permissions for cookies at url"), before and after the shortcut that grants
   `activeTab`. `activeTab` gives no cookie access.
2. With a host permission for the page's host, `getAll` returns HttpOnly cookies (the page's
   `document.cookie` does not) and `set` works.
3. With a permission for `*://app.example.test/*` only, the cookie `Domain=example.test`, which
   the browser sends to `app.example.test`, is NOT returned. With `*://app.example.test/*` and
   `*://example.test/*` it is returned and can be removed. That permission also returns the
   host-only cookies of `example.test`, which are not sent to `app.example.test`.
4. A partitioned (CHIPS) cookie set by a third-party frame is stored by Chrome and readable only
   with a permission for the frame's host and `partitionKey`; Brave headless did not store it.
   `getAll` with `partitionKey: {}` returns the cookies of every partition and the unpartitioned
   ones (Chrome 159; the reference does not describe an empty `partitionKey`).
5. With `<all_urls>`, cookies of `chromewebstore.google.com` are refused in Brave, Chrome and Edge
   159 (`set` fails with "No host permissions", `getAll` returns an empty list without an error);
   `microsoftedge.microsoft.com` is refused the same way in Edge 159 and allowed in Brave and
   Chrome 159. Probe: `probe/probe-store.mjs`.
6. With `optional_host_permissions: ["http://*/*", "https://*/*"]`, `permissions.request` for
   `*://host/*` is rejected ("Only permissions specified in the manifest may be requested"); with
   `["*://*/*"]` it is accepted (Brave and Chrome 159, `probe/probe-opt.mjs`, also caught by
   `test/e2e.mjs`).
7. Without `activeTab`, `tabs` or a host permission, `tabs.get(id).url` is `undefined`
   (`test/e2e.mjs`), so the popup needs `activeTab` to know the site before access is granted.
8. `chrome.cookies.remove({url, name})` deletes every cookie with that name that the browser
   would send to the URL, not one cookie: with `dup` on `app.example.test` path `/`, path
   `/admin` and on `.example.test`, removing at `https://app.example.test/admin` deleted all
   three; at `/` it deleted two (Brave and Chrome 159, `probe/probe-rm.mjs`). Setting the same
   name, domain, path (and partition) again with an expiry in the past deletes exactly that one.
   `cookies.set` can also return another cookie with the same name than the one it wrote.
9. Private windows: a browser started with `--incognito` (Microsoft Edge: `--inprivate`; Edge
   ignores `--incognito`) opens its first tab in a private window. With the extension allowed in
   private windows, `getAllCookieStores` lists that tab under store `"1"` and the normal tabs
   under `"0"` (Brave 159, `probe/probe-incognito2.mjs`). In Brave, Chrome and Edge 159 the
   popup of the private tab lists only the private cookies and the popup of a normal tab only
   the normal ones (`test/e2e.mjs`).
10. A tab of a separate browser context made with the DevTools command
    `Target.createBrowserContext`, with the extension allowed in private windows: `tabs.query`
    lists it (incognito, with its address), `chrome.tabs.get(id)` rejects with "No tab with id",
    and `getAllCookieStores` lists only store `"0"` without it (Brave 159,
    `probe/probe-incognito3.mjs`; the `tabs.get` rejection also in Chrome and Edge 159,
    `test/e2e.mjs`). The popup opened with `?tab=<id>` shows "The address of this tab can't be
    read". A tab the popup can read but no store lists gets its own message ("no cookie store
    for this tab"); the test produces that answer with a test-only script in a copy, because a
    headless test cannot open the toolbar popup inside that context.
11. Microsoft Edge opens `chrome://version` as `edge://version`; the test reads the address of
    the version page from the target it opened instead of assuming the scheme.
12. `cookies.set` with `domain` equal to a host that has no registrable domain (`localhost`,
    `127.0.0.1`) writes a host-only cookie. An expiring `cookies.set` with an empty name and an
    empty value is refused (`Failed to parse or set cookie named "".`); with a non-empty value
    it deletes the nameless cookie (Brave, Chrome and Edge 159, `probe/probe-review.mjs`). The
    editor therefore offers no domain option on such hosts, import writes such entries as
    host-only, and delete uses the value `x` for a cookie with an empty name.

## Approaches considered

1. **Per-site host permission when used (chosen).** `optional_host_permissions` for http and
   https; the person grants access for the current site with the browser's own permission
   dialog, from a button in the popup. Access exists only for sites the person granted, and can
   be removed in the popup.
2. **Host access to all websites at install.** No dialog per site, but the install warning says
   the extension can read and change all data on all websites, and the access exists while the
   extension is not used. Rejected: contradicts the reason for building it.
3. **DevTools panel.** DevTools gives extensions no cookie API; it would still need approach 1 or
   2. Rejected.

Approach chosen by me; Tian said "do it yourself".

## Decisions

### Scope: "the cookies of this site"

- The site = the host of the current tab's URL, http or https only. Other schemes (browser
  pages, extension pages, `file:`, `data:`, the extension store) show "Cookies of this page
  can't be managed" with the reason.
- The list shows every cookie the browser would send to that host, for any path: host-only
  cookies whose domain equals the host, and domain cookies whose domain equals the host or one
  of its parent domains down to the registrable domain. Cookies of other hosts that the granted
  permissions happen to expose (fact 3) are filtered out in code.
- Partitioned cookies are shown when their `partitionKey.topLevelSite` equals the page's site
  (scheme + registrable domain), marked "Partitioned"; edits keep the `partitionKey` unchanged.
- Cookies of the tab's own cookie store (`cookies.getAllCookieStores`, the store whose `tabIds`
  contain the tab), so an incognito tab shows incognito cookies when the person allowed the
  extension in incognito. Every `chrome.cookies` call passes that `storeId`.
- Registrable domain from the Public Suffix List (ICANN and private sections, as browsers use it
  for cookies). The list is a data file in the repository, pinned to one commit of
  `publicsuffix/list` with its SHA-256 checked by `tools/update-psl.mjs`; the generated module
  holds only the rules. It is data, not code; its MPL-2.0 notice goes into NOTICE.md. Without it,
  `x.example.go.id` would ask access to `go.id` and `foo.github.io` to `github.io`.
- IP addresses and single-label hosts (`localhost`) have no parent domains.

### Access

- Manifest: `permissions: ["cookies", "activeTab"]`, `optional_host_permissions: ["*://*/*"]`
  (fact 6). No `host_permissions`, no `scripting`, no `storage`, no `tabs`. `activeTab` is there
  because the popup must read the tab's address before access exists (fact 7); the click on the
  icon or the shortcut grants it for that tab only.
- `minimum_chrome_version` 130: `partitionKey.hasCrossSiteAncestor` is "Chrome 130+" and
  `partitionKey` "Chrome 119+" in the official reference
  (https://developer.chrome.com/docs/extensions/reference/api/cookies, read 2026-12-28). The
  reference gives no version for `optional_host_permissions`.
- The extension stores `chromewebstore.google.com` and `microsoftedge.microsoft.com` show
  "Cookie Manager does not manage the cookies of extension stores" in every browser (fact 5):
  without this rule the list would be empty as if the store had no cookies.
- No access for the site: the popup shows the host, the exact domains that would be granted
  (host plus parent domains down to the registrable domain, e.g. `app.example.com`,
  `example.com`) and a "Grant access" button. The button calls `permissions.request` with
  exact patterns `*://<domain>/*` for those domains, inside the click.
- "Remove access" removes those patterns with `permissions.remove`. A pattern shared with another
  granted site (a common parent domain) is removed too; the popup says which sites lose access
  before removing.
- "Sites with access" lists `permissions.getAll().origins` with a remove button for each, so the
  person sees everything the extension can reach.

### Popup

- One popup page (`popup.html`), no background service worker: nothing runs when the popup is
  closed. Opened by the toolbar icon or `_execute_action` (suggested Alt+Shift+C).
- Size 720 × 560 CSS px (the browser maximum is 800 × 600).
- Header: host, cookie count, search field, "Add", menu for import, export, sites with access.
- Table: checkbox, name, value (one line, cut with an ellipsis), domain, path, expires (local
  date and time from `toLocaleString`, or "Session"), flags (Secure, HttpOnly, SameSite,
  Partitioned, host-only). Sorted by domain, then path, then name. Select all applies to the
  rows the search shows.
- Search: case-insensitive substring of name, value, domain or path.
- Values are shown as stored, without URL decoding.
- The list refreshes from `cookies.onChanged` while the popup is open (changes for other hosts
  are ignored), coalesced to one refresh per animation frame.
- Every text from a cookie is placed with `textContent` or input `value`; no `innerHTML` anywhere.

### Edit and add

- Form fields: name, value, domain (host only, or a domain cookie on the host or one of its
  parent domains down to the registrable domain), path, expires (session, or local date and
  time with seconds), Secure, HttpOnly, SameSite (unspecified, no restriction, Lax, Strict).
  Partitioned cookies keep their partition. Creating a new partitioned cookie is not offered
  (my call: not needed to manage a site, and Brave did not store partitioned cookies in fact 4).
- Save calls `cookies.set` with the cookie's URL built from domain, path and Secure. The browser
  decides what is valid (`__Host-`/`__Secure-` prefixes, SameSite=None without Secure, size);
  a refused cookie shows the browser's error text and nothing else changes.
- The cookies API has no rename. When name, domain, path, host-only or partition change, the new
  cookie is set first and the old one removed only after the set succeeded; the form says
  "the old cookie will be deleted".
- Delete: selected rows, after an inline confirmation in the popup (no `confirm()` dialog).
  Each cookie is deleted by setting its exact name, domain, path, Secure flag, partition and
  store again with an expiry in the past, then looked up to confirm it is gone; `cookies.remove`
  is never used (fact 8). The same applies to the old cookie after a rename.
- Whether a save worked is decided by looking up the cookie under the key of the form's
  details, never from the cookie `cookies.set` returns (fact 8).
- Before every write (save, delete, import) the tab's address is read again; when the host is
  no longer the managed host, nothing is written, a notice says so, and the manager starts again
  for the tab's current address.
- A past expiry in the form is refused with a message pointing to Delete, because it would
  delete the cookie.

### Copy, export, import

- Copy (inside the click, `navigator.clipboard.writeText`, no `clipboardWrite` permission):
  value of one cookie; selected cookies as JSON; as Netscape `cookies.txt`; as a `Cookie:` header
  value (`name=value; name2=value2`, only cookies sent to the tab's exact URL path and scheme).
- Export: selected cookies (or all shown when none is selected) as a JSON file or `cookies.txt`,
  through an `<a download>` link to a blob URL (no `downloads` permission). File name
  `cookies-<host>-<yyyymmdd-hhmmss>.json` / `.txt`, local time. The popup warns once per export
  that the file contains login sessions.
- JSON format: an array of objects with the `chrome.cookies.Cookie` fields (name, value, domain,
  hostOnly, path, secure, httpOnly, sameSite, session, expirationDate, partitionKey). The same
  shape as other cookie extensions export, so their files import.
- Import normalisation, one fixed rule per field (my call; no list of other extensions is
  targeted, the rules cover the variants of that shape): `sameSite` accepts `unspecified`,
  `no_restriction`, `lax`, `strict` in any letter case, and `null` or missing = `unspecified`;
  any other value skips the entry. `domain` with a leading dot = domain cookie; without a dot,
  `hostOnly: false` = domain cookie, otherwise host-only. `path` missing = `/`. `session: true`
  or `expirationDate` missing = session cookie; `expirationDate` must be a finite number.
  `secure`/`httpOnly` missing = false; any non-boolean value skips the entry. `name` and `value`
  must be strings. Unknown fields (`storeId`, `id`, …) are ignored; `storeId` is never used, the
  tab's store is.
- Import: choose a file or paste text. JSON or Netscape `cookies.txt` (`#HttpOnly_` prefix
  understood), detected from the content. At most 1 MB and 1000 cookies. Every entry is
  validated (types, required fields, known `sameSite` values). Entries are skipped, with the
  reason shown per entry, when: the domain is not the host or one of its parent domains down to
  the registrable domain, the cookie already expired, a field is invalid, or the browser refuses
  it. Before writing, the popup shows how many will be added, how many replace an existing
  cookie, how many are skipped; nothing is written until "Import" is clicked.
- The builder measures in real Brave and Chrome on macOS whether the popup stays open during the
  file chooser and whether a download from the popup completes. If either fails, that action
  opens the same page in a tab (`popup.html?tab=<id>`), and the reason is written here.

### Quality and verification

- No dependencies, no build step for the extension. Node only for tests and tools (pinned version
  as in the other two repositories).
- Extension pages have CSP `script-src 'self'; object-src 'none'; base-uri 'none';
  frame-ancestors 'none'; connect-src 'self'` (a test proves no outgoing request is possible).
- Text through `chrome.i18n` (`_locales`, English default, Indonesian).
- Unit tests (`node --test`): domain matching, registrable domain, JSON and `cookies.txt` parsing
  and writing (round trip), import validation, file names, `Cookie:` header.
- Browser test (`test/e2e.mjs`, same CDP-over-pipe loading as the other two repositories) in
  headless Brave, Google Chrome and Microsoft Edge 159: list (HttpOnly, parent-domain, deep path,
  partitioned, filtered foreign host; in a browser that does not store the partitioned test
  cookie, the test asserts it is absent from the browser's own store and reports the partition
  checks as not applicable for that browser instead of passing them), search, select, add, edit with rename, delete, copy,
  export, import with skipped entries, incognito store, no access before grant, removal of
  access, no network. Each check gets a mutation control that proves it fails on broken code.
  The permission dialog cannot be clicked in a test; the test copy grants the patterns in its
  manifest, and Tian clicks the real dialog in Brave.
- The popup's time from load to list shown is measured and reported (not assumed). Measured
  2026-12-28 in headless browsers 159 on this MacBook, from the start of the page to the list
  shown: Brave 32 ms (39 cookies) and 31 ms (159 cookies), Chrome 27 ms and 32 ms, Edge 42 ms
  and 54 ms. 159 is the most cookies the browser kept for `example.test` when the test set 180.
- The unchanged extension is opened through its real popup with the keyboard shortcut
  (`Input.dispatchKeyEvent`), so the `activeTab` path is tested as a person uses it.

## Visual design

Visual Kreasi theme from the other two extensions (`theme.css` tokens, Montserrat and IBM Plex
Sans as bundled WOFF2, contrast 4.5:1 or more measured by the browser test). Icon: the Visual
Kreasi mark in a third color pair so it can be told apart from the other two in the toolbar.

## Where this work ends

Same as the other two extensions (my call): the repository is finished and tested locally on a
branch; pushing to a public `visualkreasi/visualkreasi-cookie-manager` repository happens only
after Tian says so; store listing text, store images and the ZIP are prepared in the repository;
Tian submits to the Chrome Web Store personally with the Visual Kreasi Dev account. No Edge
Add-ons listing in this work.

## Left to the builder

Minimum Chrome version (from the API fields used, with the source), the icon color pair, the
exact layout inside the 720 × 560 popup, wording of messages, store listing text and images.
