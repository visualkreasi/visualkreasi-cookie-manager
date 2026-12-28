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
