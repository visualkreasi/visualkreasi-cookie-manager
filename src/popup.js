// Cookie Manager popup: the cookies of the site in the current tab. The same page also runs in a
// tab of its own as popup.html?tab=<id> (used by the browser test).
import { PSL_RULES } from './psl.js';
import { makeRules, cookieKey, cookieDomains, registrableDomain, siteOf } from './domain.js';
import { accessPatterns, hasAccess, requestAccess, patternHost, grantedOrigins, sitesLosingAccess, removeAccess } from './access.js';
import { listCookies, watchCookies, saveCookie, removeCookies, sameHost, detailsKey, cookieShownForTab } from './cookie-store.js';
import { toJson, toNetscape, toHeader, exportFileName } from './cookie-format.js';
import { parseImport, MAX_IMPORT_BYTES } from './cookie-import.js';

const RULES = makeRules(PSL_RULES);
// Browsers refuse extensions on their own extension stores (measured in Brave, Chrome and Edge
// 159 for chromewebstore.google.com, in Edge 159 for microsoftedge.microsoft.com), so the
// manager does not offer these hosts at all.
const STORE_HOSTS = ['chromewebstore.google.com', 'microsoftedge.microsoft.com'];

const state = {
  tab: null,
  renders: 0,
  cookies: [],
  selected: new Set(),
  query: '',
  stopWatching: null,
  editing: null,
  importing: null,
};

const REASON_KEYS = {
  'foreign-domain': 'reasonForeignDomain',
  expired: 'reasonExpired',
  'invalid-line': 'reasonInvalidLine',
  'invalid-name': 'reasonInvalidName',
  'invalid-value': 'reasonInvalidValue',
  'invalid-domain': 'reasonInvalidDomain',
  'invalid-path': 'reasonInvalidPath',
  'invalid-flag': 'reasonInvalidFlag',
  'invalid-same-site': 'reasonInvalidSameSite',
  'invalid-expiration': 'reasonInvalidExpiration',
  'invalid-partition': 'reasonInvalidPartition',
};
const IMPORT_ERROR_KEYS = {
  'too-large': 'importTooLarge',
  'too-many': 'importTooMany',
  'unknown-format': 'importUnknownFormat',
  'invalid-json': 'importInvalidJson',
};

function element(id) {
  return document.getElementById(id);
}

// Fills every element with a data-i18n attribute with its text, and sets language and
// direction of the page.
function applyTexts() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = chrome.i18n.getMessage(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = chrome.i18n.getMessage(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll('[data-i18n-label]')) {
    node.setAttribute('aria-label', chrome.i18n.getMessage(node.dataset.i18nLabel));
  }
  // The language of the texts the browser picked (it can differ from the browser's own UI
  // language when the extension has no texts for that language).
  document.documentElement.lang = chrome.i18n.getMessage('textLanguage');
  document.documentElement.dir = chrome.i18n.getMessage('@@bidi_dir');
}

// The tab whose cookies are managed: ?tab=<id> when given (digits only), otherwise the active
// tab of the current window. Returns { id, url, host, storeId } or { unsupported: reason }.
// 'no-store': the extension sees the tab but no cookie store lists it (measured in Brave 159 for a
// tab of a separate browser context: chrome.tabs.query lists it, getAllCookieStores does not).
export async function resolveTab() {
  const parameter = new URLSearchParams(location.search).get('tab');
  let tab = null;
  if (parameter !== null && /^[0-9]{1,10}$/.test(parameter)) {
    tab = await chrome.tabs.get(Number(parameter)).catch(function () { return null; });
  } else {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs.length === 1 ? tabs[0] : null;
  }
  if (tab === null || typeof tab.url !== 'string' || tab.url === '') {
    return { unsupported: 'no-url' };
  }
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return { unsupported: 'scheme' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { unsupported: 'scheme' };
  }
  if (STORE_HOSTS.includes(url.hostname)) {
    return { unsupported: 'store' };
  }
  const stores = await chrome.cookies.getAllCookieStores();
  const store = stores.find(function (s) { return s.tabIds.includes(tab.id); });
  if (store === undefined) {
    return { unsupported: 'no-store' };
  }
  return { id: tab.id, url: tab.url, host: url.hostname, storeId: store.id };
}

function showView(name) {
  for (const view of ['unsupported', 'no-access', 'ready']) {
    element('view-' + view).hidden = view !== name;
  }
  document.body.dataset.state = name;
  state.renders += 1;
  document.body.dataset.renders = String(state.renders);
}

function fillList(list, items) {
  list.replaceChildren();
  for (const item of items) {
    const entry = document.createElement('li');
    entry.textContent = item;
    list.append(entry);
  }
}

async function showSites() {
  const list = element('sites-list');
  list.replaceChildren();
  const origins = await grantedOrigins();
  for (const origin of origins) {
    const host = patternHost(origin);
    const entry = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'site-name';
    name.textContent = host === null ? origin : host;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'link danger';
    remove.textContent = chrome.i18n.getMessage('siteRemove');
    remove.addEventListener('click', async function () {
      remove.disabled = true;
      const removed = await removeAccess([origin]).catch(function () { return false; });
      if (!removed) {
        remove.disabled = false;
        return;
      }
      await showSites();
      await start();
    });
    entry.append(name, remove);
    list.append(entry);
  }
  element('sites-empty').hidden = origins.length > 0;
  element('sites').hidden = false;
}

async function showRemoveConfirm() {
  const host = state.tab.host;
  fillList(element('removing-domains'), accessPatterns(host, RULES).map(patternHost));
  const losing = await sitesLosingAccess(host, RULES);
  fillList(element('losing-sites'), losing);
  element('losing-text').hidden = losing.length === 0;
  element('remove-error').hidden = true;
  element('remove-confirm').hidden = false;
}

async function confirmRemove() {
  const host = state.tab.host;
  const patterns = accessPatterns(host, RULES);
  let message = '';
  const removed = await removeAccess(patterns).catch(function (error) {
    message = error && error.message ? error.message : String(error);
    return false;
  });
  if (!removed) {
    element('remove-error').textContent = chrome.i18n.getMessage('removeFailed', [message]);
    element('remove-error').hidden = false;
    return;
  }
  element('remove-confirm').hidden = true;
  await start();
}

// Cookies that match the search (case-insensitive substring of name, value, domain or path).
function shownCookies() {
  const query = state.query.toLowerCase();
  if (query === '') {
    return state.cookies;
  }
  return state.cookies.filter(function (cookie) {
    return cookie.name.toLowerCase().includes(query) || cookie.value.toLowerCase().includes(query)
      || cookie.domain.toLowerCase().includes(query) || cookie.path.toLowerCase().includes(query);
  });
}

function flagsText(cookie) {
  const flags = [];
  if (cookie.hostOnly === true) {
    flags.push('Host-only');
  }
  if (cookie.secure === true) {
    flags.push('Secure');
  }
  if (cookie.httpOnly === true) {
    flags.push('HttpOnly');
  }
  const sameSite = { no_restriction: 'SameSite=None', lax: 'SameSite=Lax', strict: 'SameSite=Strict' }[cookie.sameSite];
  if (sameSite !== undefined) {
    flags.push(sameSite);
  }
  if (cookie.partitionKey !== undefined && cookie.partitionKey !== null) {
    flags.push('Partitioned');
  }
  return flags.join(' ');
}

function expiresText(cookie) {
  if (cookie.session === true) {
    return chrome.i18n.getMessage('session');
  }
  return new Date(cookie.expirationDate * 1000).toLocaleString();
}

function cell(className, text) {
  const node = document.createElement('td');
  node.className = className;
  node.textContent = text;
  // The cell is cut with an ellipsis; the full text shows on hover (an attribute, not HTML).
  node.title = text;
  return node;
}

function renderList() {
  const shown = shownCookies();
  const rows = element('rows');
  rows.replaceChildren();
  for (const cookie of shown) {
    const key = cookieKey(cookie);
    const row = document.createElement('tr');
    row.dataset.key = key;
    row.addEventListener('click', function () {
      openEditor(cookie);
    });
    const selectCell = document.createElement('td');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.selected.has(key);
    box.setAttribute('aria-label', chrome.i18n.getMessage('selectCookie'));
    box.addEventListener('click', function (event) {
      event.stopPropagation();
      if (box.checked) {
        state.selected.add(key);
      } else {
        state.selected.delete(key);
      }
      renderList();
    });
    selectCell.append(box);
    row.classList.toggle('selected', box.checked);
    row.append(selectCell, cell('name', cookie.name), cell('value', cookie.value), cell('domain', cookie.domain),
      cell('path', cookie.path), cell('expires', expiresText(cookie)), cell('flags', flagsText(cookie)));
    rows.append(row);
  }
  const selectAll = element('select-all');
  const shownSelected = shown.filter(function (cookie) { return state.selected.has(cookieKey(cookie)); }).length;
  selectAll.checked = shown.length > 0 && shownSelected === shown.length;
  selectAll.indeterminate = shownSelected > 0 && shownSelected < shown.length;
  let count = shown.length === state.cookies.length
    ? (state.cookies.length === 1 ? chrome.i18n.getMessage('countAllOne') : chrome.i18n.getMessage('countAll', [String(state.cookies.length)]))
    : (state.cookies.length === 1 ? chrome.i18n.getMessage('countShownOne', [String(shown.length)]) : chrome.i18n.getMessage('countShown', [String(shown.length), String(state.cookies.length)]));
  if (state.selected.size > 0) {
    count += ' · ' + chrome.i18n.getMessage('countSelected', [String(state.selected.size)]);
  }
  element('count').textContent = count;
  element('delete').disabled = state.selected.size === 0;
  element('copy-value').disabled = state.selected.size !== 1;
  const empty = element('empty');
  empty.hidden = shown.length > 0;
  empty.textContent = chrome.i18n.getMessage(state.cookies.length === 0 ? 'emptyList' : 'emptySearch');
  state.renders += 1;
  document.body.dataset.renders = String(state.renders);
}

// Reads the cookies again; selected keys that no longer exist are dropped.
async function loadCookies() {
  const tab = state.tab;
  const cookies = await listCookies(tab, RULES);
  if (state.tab !== tab) {
    return;
  }
  state.cookies = cookies;
  const keys = new Set(cookies.map(cookieKey));
  for (const key of Array.from(state.selected)) {
    if (!keys.has(key)) {
      state.selected.delete(key);
    }
  }
  renderList();
}

async function showReady() {
  await loadCookies();
  showView('ready');
  if (document.body.dataset.readyMs === undefined) {
    document.body.dataset.readyMs = String(Math.round(performance.now()));
  }
  state.stopWatching = watchCookies(state.tab, RULES, loadCookies);
}

// The cookies the person selected, in list order.
function selectedCookies() {
  return state.cookies.filter(function (cookie) { return state.selected.has(cookieKey(cookie)); });
}

function twoDigits(number) {
  return number < 10 ? '0' + number : String(number);
}

// Value for <input type="datetime-local" step="1"> in local time.
function localDateTime(seconds) {
  const date = new Date(seconds * 1000);
  return date.getFullYear() + '-' + twoDigits(date.getMonth() + 1) + '-' + twoDigits(date.getDate())
    + 'T' + twoDigits(date.getHours()) + ':' + twoDigits(date.getMinutes()) + ':' + twoDigits(date.getSeconds());
}

function closePanels() {
  element('editor').hidden = true;
  element('import-panel').hidden = true;
  state.importing = null;
  element('delete-confirm').hidden = true;
  element('remove-confirm').hidden = true;
  state.editing = null;
}

// The tab left the site: nothing is written, the notice is shown and the manager starts again
// for the tab's current address.
async function hostChanged() {
  closePanels();
  element('notice').textContent = chrome.i18n.getMessage('hostChanged');
  element('notice').hidden = false;
  await start();
}

// Details from the form, or { error } when the expiry is not valid.
function formDetails() {
  const old = state.editing.old;
  const domain = element('f-domain').value;
  const details = {
    name: element('f-name').value,
    value: element('f-value').value,
    hostOnly: domain === '',
    path: element('f-path').value,
    secure: element('f-secure').checked,
    httpOnly: element('f-httponly').checked,
    sameSite: element('f-samesite').value,
  };
  if (domain !== '') {
    details.domain = domain;
  }
  if (!element('f-session').checked) {
    const text = element('f-expires').value;
    if (old !== null && old.session !== true && text === state.editing.initialExpires) {
      details.expirationDate = old.expirationDate;
    } else {
      const time = new Date(text).getTime();
      if (text === '' || !Number.isFinite(time)) {
        return { error: chrome.i18n.getMessage('errorDate') };
      }
      details.expirationDate = time / 1000;
    }
    if (details.expirationDate <= Date.now() / 1000) {
      return { error: chrome.i18n.getMessage('errorPast') };
    }
  }
  if (old !== null && old.partitionKey !== undefined && old.partitionKey !== null) {
    details.partitionKey = old.partitionKey;
  }
  return { details: details };
}

function updateKeyNote() {
  const old = state.editing === null ? null : state.editing.old;
  if (old === null) {
    element('f-key-note').hidden = true;
    return;
  }
  const result = formDetails();
  const details = result.details !== undefined ? result.details : {
    name: element('f-name').value,
    hostOnly: element('f-domain').value === '',
    domain: element('f-domain').value,
    path: element('f-path').value,
    partitionKey: old.partitionKey,
  };
  element('f-key-note').hidden = detailsKey(state.tab, details) === cookieKey(old);
}

function openEditor(cookie) {
  closePanels();
  state.editing = { old: cookie, initialExpires: '' };
  const host = state.tab.host;
  element('editor-title').textContent = chrome.i18n.getMessage(cookie === null ? 'editorAdd' : 'editorEdit');
  const domainSelect = element('f-domain');
  domainSelect.replaceChildren();
  const hostOnly = document.createElement('option');
  hostOnly.value = '';
  hostOnly.textContent = chrome.i18n.getMessage('hostOnlyOption', [host]);
  domainSelect.append(hostOnly);
  // A host without registrable domain gets no domain option: the browser writes a domain equal to
  // the host as host-only (measured in Brave, Chrome and Edge 159).
  const domains = registrableDomain(host, RULES) === null ? [] : cookieDomains(host, RULES);
  for (const domain of domains) {
    const option = document.createElement('option');
    option.value = domain;
    option.textContent = chrome.i18n.getMessage('domainOption', [domain]);
    domainSelect.append(option);
  }
  if (cookie === null) {
    element('f-name').value = '';
    element('f-value').value = '';
    domainSelect.value = '';
    element('f-path').value = '/';
    element('f-session').checked = true;
    element('f-expires').value = '';
    element('f-secure').checked = state.tab.url.startsWith('https:');
    element('f-httponly').checked = false;
    element('f-samesite').value = 'unspecified';
    element('f-partition-note').hidden = true;
  } else {
    element('f-name').value = cookie.name;
    element('f-value').value = cookie.value;
    domainSelect.value = cookie.hostOnly === true ? '' : (cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain);
    element('f-path').value = cookie.path;
    element('f-session').checked = cookie.session === true;
    element('f-expires').value = cookie.session === true ? '' : localDateTime(cookie.expirationDate);
    state.editing.initialExpires = element('f-expires').value;
    element('f-secure').checked = cookie.secure === true;
    element('f-httponly').checked = cookie.httpOnly === true;
    element('f-samesite').value = cookie.sameSite;
    const partitioned = cookie.partitionKey !== undefined && cookie.partitionKey !== null;
    element('f-partition-note').hidden = !partitioned;
    element('f-partition-note').textContent = partitioned ? chrome.i18n.getMessage('partitionNote', [cookie.partitionKey.topLevelSite]) : '';
  }
  element('f-expires').disabled = element('f-session').checked;
  element('f-error').hidden = true;
  element('f-save').disabled = false;
  element('f-key-note').hidden = true;
  element('editor').hidden = false;
  element('f-name').focus();
}

async function submitEditor(event) {
  event.preventDefault();
  if (state.editing === null) {
    return;
  }
  const result = formDetails();
  if (result.error !== undefined) {
    element('f-error').textContent = result.error;
    element('f-error').hidden = false;
    return;
  }
  element('f-save').disabled = true;
  const tab = state.tab;
  if (!(await sameHost(tab))) {
    await hostChanged();
    return;
  }
  const saved = await saveCookie(tab, state.editing.old, result.details);
  element('f-save').disabled = false;
  if (!saved.ok) {
    element('f-error').textContent = saved.error;
    element('f-error').hidden = false;
    return;
  }
  closePanels();
  await loadCookies();
}

function showDeleteConfirm() {
  const count = state.selected.size;
  if (count === 0) {
    return;
  }
  closePanels();
  element('delete-text').textContent = count === 1 ? chrome.i18n.getMessage('deleteConfirmOne') : chrome.i18n.getMessage('deleteConfirm', [String(count)]);
  element('delete-error').hidden = true;
  element('delete-yes').disabled = false;
  element('delete-confirm').hidden = false;
}

async function confirmDelete() {
  element('delete-yes').disabled = true;
  const tab = state.tab;
  if (!(await sameHost(tab))) {
    await hostChanged();
    return;
  }
  const result = await removeCookies(tab, selectedCookies());
  await loadCookies();
  if (result.failed.length > 0) {
    element('delete-error').textContent = result.failed.length === 1
      ? chrome.i18n.getMessage('deleteFailedOne', [result.failed[0].error])
      : chrome.i18n.getMessage('deleteFailed', [String(result.failed.length), result.failed[0].error]);
    element('delete-error').hidden = false;
    element('delete-yes').disabled = false;
    return;
  }
  element('delete-confirm').hidden = true;
}

function showStatus(text) {
  element('status').textContent = text;
  element('status').hidden = false;
}

// The selected cookies, or every shown cookie when none is selected.
function chosenCookies() {
  return state.selected.size > 0 ? selectedCookies() : shownCookies();
}

// Writes the text to the clipboard inside the click (no clipboardWrite permission needed).
function copyText(text, done) {
  navigator.clipboard.writeText(text).then(function () {
    showStatus(done);
  }, function (error) {
    showStatus(chrome.i18n.getMessage('copyFailed', [error && error.message ? error.message : String(error)]));
  });
}

// Cookies the browser sends with a request to the tab's exact address (path and scheme).
async function headerCookies() {
  const tab = state.tab;
  const plain = await chrome.cookies.getAll({ url: tab.url, storeId: tab.storeId });
  const partitioned = await chrome.cookies.getAll({ url: tab.url, storeId: tab.storeId, partitionKey: {} });
  const byKey = new Map();
  for (const cookie of plain.concat(partitioned)) {
    if (cookieShownForTab(cookie, tab, RULES)) {
      byKey.set(cookieKey(cookie), cookie);
    }
  }
  return Array.from(byKey.values());
}

// Saves the text as a file through a link to a blob URL (no downloads permission needed).
function download(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type: type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
}

function resetImportResult() {
  state.importing = null;
  for (const id of ['import-error', 'import-summary', 'import-run', 'import-result']) {
    element(id).hidden = true;
  }
  element('import-skipped').replaceChildren();
  element('import-refused').replaceChildren();
}

function openImport() {
  closePanels();
  element('import-text').value = '';
  element('import-file').value = '';
  resetImportResult();
  element('import-panel').hidden = false;
}

function showImportError(key) {
  resetImportResult();
  element('import-error').textContent = chrome.i18n.getMessage(key);
  element('import-error').hidden = false;
}

// Parses the text and shows what Import would do. Nothing is written here.
function previewImport(text) {
  resetImportResult();
  const tab = state.tab;
  const parsed = parseImport(text, tab.host, RULES, Date.now() / 1000, siteOf(tab.url, RULES));
  if (parsed.error !== undefined) {
    showImportError(IMPORT_ERROR_KEYS[parsed.error]);
    return;
  }
  const existing = new Set(state.cookies.map(cookieKey));
  const replacing = parsed.cookies.filter(function (details) { return existing.has(detailsKey(tab, details)); }).length;
  element('import-summary').textContent = chrome.i18n.getMessage('importSummary', [String(parsed.cookies.length), String(replacing), String(parsed.skipped.length)]);
  element('import-summary').hidden = false;
  const list = element('import-skipped');
  for (const skipped of parsed.skipped) {
    const item = document.createElement('li');
    item.textContent = chrome.i18n.getMessage('importSkippedEntry', [String(skipped.entry), chrome.i18n.getMessage(REASON_KEYS[skipped.reason])]);
    list.append(item);
  }
  state.importing = { tab: tab, cookies: parsed.cookies };
  element('import-run').hidden = parsed.cookies.length === 0;
  element('import-run').disabled = false;
}

async function readImportFile() {
  const file = element('import-file').files[0];
  if (file === undefined) {
    return;
  }
  if (file.size > MAX_IMPORT_BYTES) {
    showImportError('importTooLarge');
    return;
  }
  const text = await file.text();
  element('import-text').value = text;
  previewImport(text);
}

async function runImport() {
  const importing = state.importing;
  if (importing === null || importing.tab !== state.tab) {
    return;
  }
  element('import-run').disabled = true;
  if (!(await sameHost(importing.tab))) {
    await hostChanged();
    return;
  }
  let written = 0;
  const refused = [];
  for (const details of importing.cookies) {
    const result = await saveCookie(importing.tab, null, details);
    if (result.ok) {
      written += 1;
    } else {
      refused.push(details.name + ': ' + result.error);
    }
  }
  element('import-run').hidden = true;
  element('import-result').textContent = chrome.i18n.getMessage('importDone', [String(written), String(refused.length)]);
  element('import-result').hidden = false;
  const list = element('import-refused');
  list.replaceChildren();
  for (const line of refused) {
    const item = document.createElement('li');
    item.textContent = line;
    list.append(item);
  }
  state.importing = null;
  await loadCookies();
}

async function start() {
  closePanels();
  element('status').hidden = true;
  if (state.stopWatching !== null) {
    state.stopWatching();
    state.stopWatching = null;
  }
  state.cookies = [];
  state.selected.clear();
  const tab = await resolveTab();
  if (tab.unsupported !== undefined) {
    state.tab = null;
    element('host').textContent = '';
    const keys = { scheme: 'unsupportedScheme', store: 'unsupportedStore', 'no-url': 'unsupportedNoUrl', 'no-store': 'unsupportedNoStore' };
    element('unsupported-text').textContent = chrome.i18n.getMessage(keys[tab.unsupported]);
    showView('unsupported');
    return;
  }
  state.tab = tab;
  element('host').textContent = tab.host;
  if (!(await hasAccess(tab.host, RULES))) {
    fillList(element('grant-domains'), accessPatterns(tab.host, RULES).map(patternHost));
    element('grant-refused').hidden = true;
    showView('no-access');
    return;
  }
  await showReady();
}

applyTexts();
element('search').addEventListener('input', function () {
  state.query = element('search').value;
  renderList();
});
element('select-all').addEventListener('click', function () {
  const shown = shownCookies();
  const select = element('select-all').checked;
  for (const cookie of shown) {
    if (select) {
      state.selected.add(cookieKey(cookie));
    } else {
      state.selected.delete(cookieKey(cookie));
    }
  }
  renderList();
});
element('grant').addEventListener('click', function () {
  // No await before the request: the browser shows its dialog only during the click.
  requestAccess(state.tab.host, RULES).then(function (granted) {
    if (granted) {
      start();
    } else {
      element('grant-refused').hidden = false;
    }
  }, function () {
    element('grant-refused').hidden = false;
  });
});
element('remove-access').addEventListener('click', showRemoveConfirm);
element('add').addEventListener('click', function () { openEditor(null); });
element('editor').addEventListener('submit', submitEditor);
element('editor').addEventListener('input', updateKeyNote);
element('editor').addEventListener('change', updateKeyNote);
element('f-session').addEventListener('change', function () { element('f-expires').disabled = element('f-session').checked; });
element('f-cancel').addEventListener('click', closePanels);
element('delete').addEventListener('click', showDeleteConfirm);
element('import').addEventListener('click', openImport);
element('import-close').addEventListener('click', closePanels);
element('import-check').addEventListener('click', function () { previewImport(element('import-text').value); });
element('import-text').addEventListener('input', resetImportResult);
element('import-file').addEventListener('change', readImportFile);
element('import-run').addEventListener('click', runImport);
element('copy-value').addEventListener('click', function () {
  const chosen = selectedCookies();
  if (chosen.length === 1) {
    copyText(chosen[0].value, chrome.i18n.getMessage('copiedValue'));
  }
});
element('copy-json').addEventListener('click', function () {
  const chosen = chosenCookies();
  copyText(toJson(chosen), chosen.length === 1 ? chrome.i18n.getMessage('copiedCookiesOne') : chrome.i18n.getMessage('copiedCookies', [String(chosen.length)]));
});
element('copy-txt').addEventListener('click', function () {
  const chosen = chosenCookies();
  const result = toNetscape(chosen);
  const copied = chosen.length - result.excludedPartitioned;
  let done = copied === 1 ? chrome.i18n.getMessage('copiedCookiesOne') : chrome.i18n.getMessage('copiedCookies', [String(copied)]);
  if (result.excludedPartitioned > 0) {
    done += ' ' + (result.excludedPartitioned === 1 ? chrome.i18n.getMessage('exportPartitionedLeftOutOne') : chrome.i18n.getMessage('exportPartitionedLeftOut', [String(result.excludedPartitioned)]));
  }
  copyText(result.text, done);
});
element('copy-header').addEventListener('click', function () {
  // The clipboard write must start inside the click; the cookies are read first through a
  // promise that ClipboardItem accepts.
  const url = state.tab.url;
  const text = headerCookies().then(function (cookies) {
    return new Blob([toHeader(cookies)], { type: 'text/plain' });
  });
  navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]).then(function () {
    showStatus(chrome.i18n.getMessage('copiedHeader', [url]));
  }, function (error) {
    showStatus(chrome.i18n.getMessage('copyFailed', [error && error.message ? error.message : String(error)]));
  });
});
element('export-json').addEventListener('click', function () {
  download(toJson(chosenCookies()), exportFileName(state.tab.host, new Date(), 'json'), 'application/json');
  showStatus(chrome.i18n.getMessage('exportWarning'));
});
element('export-txt').addEventListener('click', function () {
  const result = toNetscape(chosenCookies());
  download(result.text, exportFileName(state.tab.host, new Date(), 'txt'), 'text/plain');
  let message = chrome.i18n.getMessage('exportWarning');
  if (result.excludedPartitioned > 0) {
    message += ' ' + (result.excludedPartitioned === 1 ? chrome.i18n.getMessage('exportPartitionedLeftOutOne') : chrome.i18n.getMessage('exportPartitionedLeftOut', [String(result.excludedPartitioned)]));
  }
  showStatus(message);
});
element('delete-no').addEventListener('click', function () { element('delete-confirm').hidden = true; });
element('delete-yes').addEventListener('click', confirmDelete);
element('remove-no').addEventListener('click', function () { element('remove-confirm').hidden = true; });
element('remove-yes').addEventListener('click', confirmRemove);
element('sites-toggle').addEventListener('click', showSites);
element('sites-close').addEventListener('click', function () { element('sites').hidden = true; });
start();
