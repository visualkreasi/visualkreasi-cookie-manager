// Cookie Manager popup: the cookies of the site in the current tab. The same page also runs in a
// tab of its own as popup.html?tab=<id> (used by the browser test).
import { PSL_RULES } from './psl.js';
import { makeRules } from './domain.js';
import { accessPatterns, hasAccess, requestAccess, patternHost, grantedOrigins, sitesLosingAccess, removeAccess } from './access.js';

const RULES = makeRules(PSL_RULES);
// Browsers refuse extensions on their own extension stores (measured in Brave, Chrome and Edge
// 159 for chromewebstore.google.com, in Edge 159 for microsoftedge.microsoft.com), so the
// manager does not offer these hosts at all.
const STORE_HOSTS = ['chromewebstore.google.com', 'microsoftedge.microsoft.com'];

const state = {
  tab: null,
  renders: 0,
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
  document.documentElement.lang = chrome.i18n.getMessage('@@ui_locale').replace('_', '-');
  document.documentElement.dir = chrome.i18n.getMessage('@@bidi_dir');
}

// The tab whose cookies are managed: ?tab=<id> when given (digits only), otherwise the active
// tab of the current window. Returns { id, url, host, storeId } or { unsupported: reason }.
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
    return { unsupported: 'no-url' };
  }
  return { id: tab.id, url: tab.url, host: url.hostname, storeId: store.id };
}

function showView(name) {
  for (const view of ['unsupported', 'no-access', 'host-changed', 'ready']) {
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

function showReady() {
  showView('ready');
  if (document.body.dataset.readyMs === undefined) {
    document.body.dataset.readyMs = String(Math.round(performance.now()));
  }
}

async function start() {
  const tab = await resolveTab();
  if (tab.unsupported !== undefined) {
    state.tab = null;
    element('host').textContent = '';
    const keys = { scheme: 'unsupportedScheme', store: 'unsupportedStore', 'no-url': 'unsupportedNoUrl' };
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
  showReady();
}

applyTexts();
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
element('remove-no').addEventListener('click', function () { element('remove-confirm').hidden = true; });
element('remove-yes').addEventListener('click', confirmRemove);
element('sites-toggle').addEventListener('click', showSites);
element('sites-close').addEventListener('click', function () { element('sites').hidden = true; });
start();
