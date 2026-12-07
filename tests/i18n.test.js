const test = require('node:test');
const assert = require('node:assert/strict');

const load = async () => ({
  ...(await import('../src/i18n/translate.js')),
  ...(await import('../src/i18n/dictionaries.js')),
});

test('translates known strings and falls back to English for unknown ones', async () => {
  const { translate } = await load();
  assert.equal(translate('Log in', 'ru'), 'Войти');
  assert.equal(translate('Log in', 'en'), 'Log in');
  assert.equal(translate('Some brand new sentence', 'kk'), 'Some brand new sentence');
});

test('translates strings with a variable part', async () => {
  const { translate } = await load();
  assert.equal(translate('Welcome back, Aida', 'ru'), 'С возвращением, Aida');
  assert.equal(translate('Results for “laptop”', 'kk'), '«laptop» бойынша нәтиже');
  assert.equal(translate('Sold to Dana?', 'ru'), 'Продано покупателю: Dana?');
  assert.equal(translate('Conversation with Dana', 'en'), 'Conversation with Dana');
});

test('Russian and Kazakh cover the same keys', async () => {
  const { dictionaries } = await load();
  const onlyRu = Object.keys(dictionaries.ru).filter((k) => !(k in dictionaries.kk));
  const onlyKk = Object.keys(dictionaries.kk).filter((k) => !(k in dictionaries.ru));
  assert.deepEqual({ onlyRu, onlyKk }, { onlyRu: [], onlyKk: [] });
});
