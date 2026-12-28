# Visual Kreasi Cookie Manager

A browser extension by [Visual Kreasi](https://visualkreasi.com/) to view, search, add, edit,
delete, copy, import and export the cookies of the website in the current tab.

- Access only to websites you allow, one website at a time, removable at any time.
- No network access, no tracking, no telemetry, no account, no stored data.
- No dependencies, no build step, no remote code. No background process: nothing runs while the
  popup is closed.
- Deletes exactly the cookie you selected, also when several cookies share a name (see
  "Why deleting is done differently" below).

![The cookie list of a website](store/screenshot-1-list.png)

## How to use

1. Open the website.
2. Click the **Visual Kreasi Cookie Manager** icon in the toolbar (a dark V on a pink square), or
   press **Alt+Shift+C** (on a Mac: **⌥⇧C**).
3. The first time on a website, click **Allow access** and confirm the browser's dialog. The popup
   shows which domains the access covers: the website's host and its parent domains down to the
   registrable domain (for `app.example.com`: `app.example.com` and `example.com`), because
   cookies of `example.com` are sent to `app.example.com` too.
4. The popup lists every cookie the browser sends to that host, for any path: name, value,
   domain, path, expiry (in your local time) and flags (Host-only, Secure, HttpOnly, SameSite,
   Partitioned).

What you can do in the popup:

- **Search** by name, value, domain or path (any letter case). **Select** cookies with the check
  boxes; the box in the header selects all cookies the search shows.
- **Add** a cookie, or click a cookie to **edit** it. Changing the name, domain or path creates
  the new cookie first and deletes the old one only after the new one exists. The browser decides
  what is valid (for example `SameSite=None` needs Secure, `__Host-` cookies need Secure, path `/`
  and no domain); a refused cookie shows the browser's message and nothing changes.
- **Delete** the selected cookies, after a confirmation in the popup.
- **Copy:** the value of the one selected cookie; the selected cookies (or all shown cookies when
  none is selected) as JSON or as Netscape `cookies.txt`; or a `Cookie` header with the cookies
  the browser sends to the page's exact address, longer paths first, then by name (this order is
  not checked against the order the browser itself sends).
- **Export** the selected cookies (or all shown cookies) as a JSON or `cookies.txt` file. The file
  contains the website's login sessions: keep it private.
- **Import** a JSON file (an array of cookies as this extension and other cookie extensions
  export) or a `cookies.txt` file, or paste the text. A preview says how many cookies will be
  added or changed and which entries are skipped and why (another website's domain, already
  expired, an invalid field). Nothing is written before you click **Import**. At most 1 MB and
  1000 cookies.
- **Remove access to this site**, or see and remove every website the extension can reach under
  **Sites with access**.

Before every change, the popup checks that the tab still shows the same website. If the tab went
to another website, nothing is written and the popup says so.

In a private (incognito) window the popup shows the cookies of that window, when Cookie Manager is
allowed in private windows (extension details, "Allow in Incognito").

## Install (before it is in the extension stores)

For Chromium-based browsers, version 130 or newer. The automated tests run on Brave 159, Google
Chrome 159 and Microsoft Edge 159.

1. Download or copy this repository.
2. Open `brave://extensions` (Chrome: `chrome://extensions`, Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `src` folder.
5. Pin **Visual Kreasi Cookie Manager** to the toolbar (puzzle-piece icon, then the pin).

The keyboard shortcut can be changed at `brave://extensions/shortcuts` (Chrome:
`chrome://extensions/shortcuts`).

## Privacy and security

- **Permissions:** `cookies` (the cookie API itself, no website access by it) and `activeTab`
  (the address of the current tab, only after you click the icon or press the shortcut). Access
  to a website's cookies is an optional host permission asked at run time, per website, with
  exact patterns such as `*://app.example.com/*` and `*://example.com/*`. Nothing is granted at
  install.
- **No network.** The extension's security policy (`connect-src 'self'`) makes the browser refuse
  every outgoing connection from it. Tested with a positive control: the same request from the
  web page itself goes through.
- **No stored data:** no settings, no history, no list of websites.
- **Cookie values are shown as text only.** The code never builds HTML from text
  (`test/source-rules.test.js` fails on `innerHTML` and similar calls), and the browser test
  checks a cookie value that contains an HTML image tag.
- No tracking, no analytics, no ads, no remote code.
- Full privacy policy: [PRIVACY.md](PRIVACY.md).

## Why deleting is done differently

The browser's own `chrome.cookies.remove` deletes every cookie with that name that the browser
would send to the given address, not one cookie. Measured in Brave 159 and Chrome 159: with a
cookie `dup` on `app.example.test` path `/`, one on path `/admin` and one on `.example.test`,
removing `dup` at `https://app.example.test/admin` deleted all three. Cookie Manager therefore
never calls it. It deletes a cookie by setting exactly that name, domain, path and partition
again with an expiry in the past, then looks it up to confirm it is gone.

## Limitations

- Browser pages, extension pages, local files and the extension stores
  (`chromewebstore.google.com`, `microsoftedge.microsoft.com`) are not managed. Browsers refuse
  extensions on their stores.
- Cookies of third-party frames embedded in the page belong to other websites and are not shown.
- Partitioned cookies are shown and can be edited (their partition stays); new partitioned
  cookies cannot be created. `cookies.txt` cannot store a partition, so a `cookies.txt` export
  leaves them out and says how many.
- Removing access to a website also removes it from other websites that share a parent domain
  (for example `app.example.com` and `shop.example.com` share `example.com`). The popup names
  those websites before removing.
- Firefox is not supported yet.

## Development

- `npm test`: unit tests of the domain rules, the Public Suffix List lookup, the export formats,
  import parsing and the source rules.
- `node test/e2e.mjs "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"` (or the path
  of Google Chrome or Microsoft Edge): browser test in headless Brave, Chrome or Edge (needs
  `openssl` in `PATH`). It loads several copies of the extension with the DevTools command
  `Extensions.loadUnpacked` (Google Chrome ignores `--load-extension`): copies that already have
  the host permissions "Allow access" asks for (a test cannot click the browser's dialog), one
  without, and the unchanged extension, which is opened through the real popup with the keyboard
  shortcut.
- `node test/mutations.mjs <browser>`: breaks the code in one place at a time and proves that the
  browser test catches each break.
- `node tools/update-psl.mjs <commit> <sha256>`: regenerates `src/psl.js` from one commit of the
  Public Suffix List, after checking the file's SHA-256.
- `node tools/make-icons.mjs <browser>`: icons from `src/images/mark.svg`.
- `node tools/make-store-images.mjs <browser>`: store images.
- `bash tools/package.sh`: the ZIP for the Chrome Web Store.

Design notes and measured browser behaviour: [docs/design.md](docs/design.md).

### Check by hand in a real browser

The automated test cannot click the browser's own permission dialog, the file chooser or a
download from the toolbar popup. Before a release, check these by hand in Brave with the
extension loaded unpacked from `src`:

1. On a real website you are logged in to, click the icon, then **Allow access**. The browser's
   dialog names the same domains the popup listed.
2. The list shows the website's HttpOnly cookies (compare with DevTools, Application, Cookies).
3. **Copy:** JSON, `cookies.txt` and the `Cookie` header paste into a text editor.
4. **Export** JSON: the file is saved, and the popup says the file contains login sessions.
5. **Import...**, then pick the exported file in the file field: the popup stays open and shows the
   preview; **Import** writes the cookies.
6. **Remove access to this site**: the popup asks for access again.
7. In a private window (extension details, **Allow in Incognito** on), the popup lists only the
   private window's cookies.

If step 4 or 5 fails because the popup closes, record it as a bug: the design (docs/design.md)
then requires that action to open `popup.html?tab=<id>` in a tab.

## License

Source code: MIT, see [LICENSE](LICENSE). The Visual Kreasi name, logotype, mark and icons are not
covered by the MIT license, and the Public Suffix List data is under the Mozilla Public License
2.0, see [NOTICE.md](NOTICE.md).
