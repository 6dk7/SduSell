const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute the actual pre-render bootstrap, without React or a DOM dependency.
// Runtime button behavior, storage events and system changes are browser checks.
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const bootstrap = html.match(/<script\b(?=[^>]*\bid=["']theme-init["'])[^>]*>([\s\S]*?)<\/script\s*>/i);
assert.ok(bootstrap, 'index.html must include the inline theme-init bootstrap');

function initialize({ saved = null, systemDark = false, storageThrows = false, omitStorage = false, media = 'available' } = {}) {
  const root = { dataset: {}, style: {} };
  const meta = { content: '#0C1D4D' };
  const storageReads = [];
  const mediaQueries = [];
  const window = {};
  if (media !== 'missing') {
    window.matchMedia = query => {
      mediaQueries.push(query);
      if (media === 'throws') throw new Error('Media query support unavailable');
      return { matches: systemDark };
    };
  }
  const context = {
    window,
    document: {
      documentElement: root,
      querySelector: selector => {
        assert.equal(selector, 'meta[name="theme-color"]');
        return { setAttribute: (name, value) => { meta[name] = value; } };
      },
    },
  };
  if (!omitStorage) {
    context.localStorage = {
      getItem: key => {
        storageReads.push(key);
        if (storageThrows) throw new Error('Storage access denied');
        return saved;
      },
    };
  }
  vm.runInNewContext(bootstrap[1], context, { timeout: 1000, filename: 'index.html#theme-init' });
  if (!omitStorage) assert.deepEqual(storageReads, ['sdusell_theme']);
  for (const query of mediaQueries) assert.equal(query, '(prefers-color-scheme: dark)');
  return { root, meta };
}

function assertTheme(result, expected) {
  assert.equal(result.root.dataset.theme, expected);
  assert.equal(result.root.style.colorScheme, expected);
  assert.equal(result.meta.content, expected === 'dark' ? '#101827' : '#F5F7FC');
}

test('theme is initialized synchronously in the head before stylesheets and React', () => {
  const start = bootstrap.index;
  const headStart = html.search(/<head\b[^>]*>/i);
  const headEnd = html.search(/<\/head\s*>/i);
  const stylesheet = html.search(/<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*>/i);
  const reactEntry = html.search(/<script\b(?=[^>]*\btype=["']module["'])[^>]*>/i);
  assert.ok(headStart >= 0 && start > headStart && start < headEnd);
  assert.ok(stylesheet > start, 'a saved dark theme must be applied before the first stylesheet');
  assert.ok(reactEntry > start, 'initial theme must not wait for the React entry point');
  const openingTag = bootstrap[0].slice(0, bootstrap[0].indexOf('>') + 1);
  assert.doesNotMatch(openingTag, /\b(?:async|defer|src)\b/i);
  assert.doesNotMatch(openingTag, /\btype\s*=\s*["']module["']/i);
});

test('a saved dark preference overrides the light system theme', () => {
  assertTheme(initialize({ saved: 'dark', systemDark: false }), 'dark');
});

test('a saved light preference overrides the dark system theme', () => {
  assertTheme(initialize({ saved: 'light', systemDark: true }), 'light');
});

test('the first visit follows both dark and light system preferences', () => {
  assertTheme(initialize({ systemDark: true }), 'dark');
  assertTheme(initialize({ systemDark: false }), 'light');
});

test('invalid stored preferences fall back to the system theme', () => {
  for (const saved of ['', 'auto', 'system', 'DARK', ' dark ', 'unexpected-value']) {
    assertTheme(initialize({ saved, systemDark: true }), 'dark');
    assertTheme(initialize({ saved, systemDark: false }), 'light');
  }
});

test('denied or missing localStorage does not prevent system theme initialization', () => {
  for (const access of [{ storageThrows: true }, { omitStorage: true }]) {
    assertTheme(initialize({ ...access, systemDark: true }), 'dark');
    assertTheme(initialize({ ...access, systemDark: false }), 'light');
  }
});

test('missing or failing matchMedia safely falls back to light while retaining a saved theme', () => {
  for (const media of ['missing', 'throws']) {
    assertTheme(initialize({ media }), 'light');
    assertTheme(initialize({ media, saved: 'dark' }), 'dark');
    assertTheme(initialize({ media, storageThrows: true }), 'light');
  }
});
