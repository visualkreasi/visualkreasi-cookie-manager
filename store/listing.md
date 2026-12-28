# Chrome Web Store listing

Text to paste into the Chrome Web Store developer dashboard. Publish from the Visual Kreasi
developer account, so the store shows Visual Kreasi as the publisher.

## Before submitting

1. The publisher display name `Visual Kreasi` and the verified contact email are set once per
   developer account, under Account. Check both before submitting.
2. The privacy policy URL below points to the `main` branch. Put the release on `main` first and
   check that the URL opens (HTTP 200) before submitting.

## Package

`bash tools/package.sh` builds `dist/visualkreasi-cookie-manager-<version>.zip`. Upload that file.

## Store listing

- **Name:** taken from the package (`Visual Kreasi Cookie Manager: private, no tracking`).
- **Summary:** taken from the package (the manifest description).
- **Category:** the closest one in the dashboard list (a developer tools or productivity category)
- **Language:** English (the package also contains Indonesian)
- **Icon:** `src/icons/default-128.png`
- **Screenshots (1280×800):** `store/screenshot-1-list.png`, `store/screenshot-2-edit.png`
- **Small promo tile (440×280):** `store/promo-small-440x280.png`
- **Homepage URL:** https://github.com/visualkreasi/visualkreasi-cookie-manager
- **Support URL:** https://github.com/visualkreasi/visualkreasi-cookie-manager/issues

### Description

```
View, search, add, edit, delete, copy, import and export the cookies of the website you are on.

HOW IT WORKS
1. Open the website.
2. Click the Visual Kreasi Cookie Manager icon, or press Alt+Shift+C.
3. The first time on a website, click Allow access and confirm the browser's dialog.
The popup lists every cookie the browser sends to that website, including HttpOnly cookies and cookies of its parent domain.

WHAT YOU CAN DO
- Search by name, value, domain or path; select one, several or all.
- Add and edit cookies: value, domain, path, expiry, Secure, HttpOnly, SameSite.
- Delete exactly the cookies you selected, also when several cookies share a name.
- Copy a value, the selected cookies as JSON or cookies.txt, or the Cookie header of the page.
- Export to a JSON or cookies.txt file; import from JSON or cookies.txt with a preview first.

PRIVATE BY DESIGN
- No access to any website until you allow it, only for that website, removable at any time.
- No network access at all: the extension's security policy blocks every outgoing connection.
- No tracking, no telemetry, no analytics, no ads, no account, no remote code, no stored data.
- No dependencies. Free and open source, so anyone can check.

Made by Visual Kreasi (https://visualkreasi.com/). Free and open source (MIT): https://github.com/visualkreasi/visualkreasi-cookie-manager
```

## Privacy practices

- **Single purpose:**
  `Shows and edits the cookies of the website in the current tab, and copies, exports and imports them, when the user opens the popup.`
- **Permission justifications:**
  - `cookies`: `Reads, writes and deletes the cookies of the website in the current tab, only after the user allowed access for that website.`
  - `activeTab`: `Reads the address of the current tab when the user clicks the toolbar icon or presses the shortcut, to know which website's cookies to show and which access to ask for.`
  - Host permissions (optional, `*://*/*`): `Asked at run time for one website at a time (its host and parent domains), when the user clicks Allow access. Never granted at install. Removable in the popup.`
- **Remote code:** No, I am not using remote code.
- **Data usage:** no data is collected. Check none of the data types. Certify the three
  statements (no sale, no use unrelated to the single purpose, no creditworthiness use).
- **Privacy policy URL:** https://github.com/visualkreasi/visualkreasi-cookie-manager/blob/main/PRIVACY.md
