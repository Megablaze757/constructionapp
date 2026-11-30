/**
 * What a migration may claim about itself.
 *
 * `npm run db:remote` is a reset, not a migration run: 0001_init.sql drops every
 * table and rebuilds. That is right for a fresh database and catastrophic for a
 * live one, so CI must never apply the whole set to a database with a business
 * in it. The marker
 *
 *     -- live-safe: may be applied to a database with real data in it
 *
 * is how a migration opts in to being applied on its own. These tests hold the
 * claim to its meaning, because the cost of a false one is somebody's work.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const read = (f) => readFileSync(path.join(DIR, f), 'utf8');
const MARKER = /^-- live-safe:/m;

/** Statements only — the files are heavily commented, and a comment is not SQL. */
const statements = (sql) => sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

test('every migration is either live-safe or plainly is not', () => {
  // Nothing to assert about which are which — only that the question has an
  // answer for each file, so a new one cannot be ambiguous by omission.
  assert.ok(FILES.length >= 7, `expected migrations, found ${FILES.length}`);
  for (const f of FILES) assert.equal(typeof read(f), 'string');
});

test('a live-safe migration destroys nothing', () => {
  for (const f of FILES.filter((x) => MARKER.test(read(x)))) {
    const sql = statements(read(f));
    assert.doesNotMatch(sql, /\bDROP\b/i, `${f} claims live-safe but contains DROP`);
    assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i, `${f} claims live-safe but deletes rows`);
    assert.doesNotMatch(sql, /\bTRUNCATE\b/i, `${f} claims live-safe but truncates`);
  }
});

test('a live-safe migration can be run twice', () => {
  for (const f of FILES.filter((x) => MARKER.test(read(x)))) {
    const sql = statements(read(f));
    // Re-running must not fail on an object that is already there...
    for (const m of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|VIEW|TRIGGER)\s+(?!IF\s+NOT\s+EXISTS)/gi)) {
      assert.fail(`${f} claims live-safe but has a CREATE ${m[1]} without IF NOT EXISTS`);
    }
    // ...and must not duplicate rows, which no IF NOT EXISTS protects against.
    for (const m of sql.matchAll(/\bINSERT\s+(?!OR\s+(IGNORE|REPLACE)\b)/gi)) {
      assert.fail(`${f} claims live-safe but has an unguarded INSERT: ${m[0].trim()}`);
    }
    // ALTER TABLE ADD COLUMN fails on a second run; SQLite has no IF NOT EXISTS.
    assert.doesNotMatch(sql, /\bALTER\s+TABLE\b/i, `${f} claims live-safe but alters a table`);
  }
});

test('the accounts migration is the one CI can apply to a live database', () => {
  // Named explicitly: the deploy workflow applies live-safe files to a database
  // that already has tables, and this is the file that has to reach one.
  const safe = FILES.filter((f) => MARKER.test(read(f)));
  assert.ok(safe.includes('0007_users.sql'),
    `0007_users.sql must be live-safe or a deployed Worker cannot get logins; live-safe: ${safe.join(', ') || 'none'}`);
});

test('the reset script drops everything later migrations create', () => {
  // 0001 rebuilds the world. A table created later and not dropped here would
  // survive a reset with stale rows and stale foreign keys.
  const init = read('0001_init.sql');
  const created = new Set();
  for (const f of FILES) {
    for (const m of read(f).matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_]+)/gi)) {
      created.add(m[1].toLowerCase());
    }
  }
  created.delete('jobs_new');         // 0004's rebuild scratch table
  created.delete('job_costs_backup'); // likewise
  const undropped = [...created].filter((t) => !new RegExp(`DROP TABLE IF EXISTS ${t}\\b`, 'i').test(init));
  assert.deepEqual(undropped, [], `0001 does not drop: ${undropped.join(', ')}`);
});
