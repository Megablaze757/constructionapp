/**
 * The service worker's shell list must name every file local mode needs.
 *
 * This is not a style check. The browser fallback imports the Worker's own
 * source, so one module missing from the shell means the app installs, looks
 * fine, and then fails to start at all with no network — the exact situation
 * the fallback exists for. Two modules (auth.js, quote-import.js) had already
 * drifted out of the list by the time this test was written.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const WORKER = fileURLToPath(new URL('../', import.meta.url));
const WEB = path.join(WORKER, '..', 'web');
const sw = readFileSync(path.join(WEB, 'sw.js'), 'utf8');

const js = (dir) => readdirSync(dir).filter((f) => f.endsWith('.js'));

test('the shell lists every Worker module the browser fallback imports', () => {
  const modules = js(path.join(WORKER, 'src')).map((f) => f.replace(/\.js$/, ''));
  assert.ok(modules.length >= 15, `expected the Worker to have modules, found ${modules.length}`);

  const missing = modules.filter((m) => !new RegExp(`'${m}'`).test(sw));
  assert.deepEqual(missing, [], `not cached, so local mode breaks offline: ${missing.join(', ')}`);
});

test('the shell lists every page', () => {
  const pages = readdirSync(WEB).filter((f) => f.endsWith('.html'));
  const missing = pages.filter((p) => !sw.includes(`'./${p}'`));
  assert.deepEqual(missing, [], `pages absent from the offline shell: ${missing.join(', ')}`);
});

test('the shell lists every top-level screen script', () => {
  const scripts = js(path.join(WEB, 'assets/js'));
  const missing = scripts.filter((f) => !sw.includes(`'./assets/js/${f}'`));
  assert.deepEqual(missing, [], `screen scripts absent from the offline shell: ${missing.join(', ')}`);
});

test('the service worker never caches API or capability-link responses', () => {
  // A stale price shown as current is worse than no price, and a cached /q/
  // page would show a client a quote that has since changed.
  assert.match(sw, /url\.pathname\.includes\('\/api\/'\)/);
  assert.match(sw, /url\.pathname\.includes\('\/q\/'\)/);
});
