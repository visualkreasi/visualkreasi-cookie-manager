import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Calls that must not appear in the extension: HTML injection, code from strings, network,
// stored data.
const FORBIDDEN = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'chrome.storage'];

function findForbidden(text) {
  return FORBIDDEN.filter(function (word) { return text.includes(word); });
}

function sourceFiles(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (name.endsWith('.js') || name.endsWith('.html')) {
      files.push(path);
    }
  }
  return files;
}

test('the scan finds a forbidden call (control)', function () {
  assert.deepEqual(findForbidden('el.innerHTML = x; fetch(url)'), ['innerHTML', 'fetch(']);
});

test('src has no HTML injection, code from strings, network or storage calls', function () {
  const files = sourceFiles(new URL('../src', import.meta.url).pathname);
  assert.ok(files.length > 0, 'src has files');
  const found = [];
  for (const file of files) {
    for (const word of findForbidden(readFileSync(file, 'utf8'))) {
      found.push(file + ': ' + word);
    }
  }
  assert.deepEqual(found, []);
});

// chrome.i18n has no plural forms. An English message with a count followed by "cookies" reads
// wrong for 1 ("1 cookies copied."), so each such message has a "...One" message that the popup
// uses when the count is 1. Messages with several counts use labels instead ("Skipped: 1").
const COUNTED = ['countAll', 'countShown', 'deleteConfirm', 'deleteFailed', 'copiedCookies', 'exportPartitionedLeftOut'];

test('a count followed by "cookies" only in messages that have a "...One" message', function () {
  const en = JSON.parse(readFileSync('src/_locales/en/messages.json', 'utf8'));
  const plural = Object.keys(en).filter(function (key) { return /\$[A-Z]+\$ (\w+ )?cookies/.test(en[key].message); });
  assert.deepEqual(plural.sort(), COUNTED.slice().sort());
});

test('every "...One" message exists in both languages, has no plural, and is used by the popup', function () {
  const popup = readFileSync('src/popup.js', 'utf8');
  for (const language of ['en', 'id']) {
    const messages = JSON.parse(readFileSync('src/_locales/' + language + '/messages.json', 'utf8'));
    for (const key of COUNTED) {
      assert.ok(messages[key + 'One'] !== undefined, language + ' ' + key + 'One');
      assert.equal(/\bcookies\b(?!\.txt)/.test(messages[key + 'One'].message), false, language + ' ' + key + 'One');
    }
  }
  for (const key of COUNTED) {
    assert.ok(popup.includes("'" + key + "One'"), 'popup.js uses ' + key + 'One');
  }
});
