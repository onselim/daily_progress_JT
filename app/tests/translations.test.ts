import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en } from '../src/lib/i18n/translations/en.ts';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

for (const code of ['tr', 'ar', 'ru', 'ka', 'fr', 'de', 'es', 'ku']) {
  test(`${code}: every text is there, with the same {values} as in English`, async () => {
    const dict = (await import(`../src/lib/i18n/translations/${code}.ts`))[code] as Record<string, string>;
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(en).sort());
    for (const [key, text] of Object.entries(en)) {
      assert.ok(dict[key].trim(), `${key} is empty`);
      assert.deepEqual([...new Set(placeholders(dict[key]))], [...new Set(placeholders(text))], key);
    }
  });
}
