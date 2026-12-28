// Décisions du lundi (src/lib/menage.ts) : npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carryOver, fate, pauseReason } from '../src/lib/menage.ts';

const DAY = 24 * 3600 * 1000;
const now = Date.parse('2026-12-28T08:00:00Z');
const row = (over = {}) => ({ downloadedAt: now - 7 * DAY, fullListens: 0, pause: null, gapAt: 0, ...over });

test('suivi coupé ou muet : rien n’est supprimé', () => {
  assert.equal(pauseReason(false, now, now), 'access');
  assert.equal(pauseReason(true, null, now), 'silent');
  assert.equal(pauseReason(true, now - 4 * DAY, now), 'silent');
  assert.equal(pauseReason(true, now - DAY, now), null);
  assert.equal(fate(row({ pause: 'access' }), now), 'wait');
  assert.equal(fate(row({ pause: 'silent' }), now), 'wait');
});

test('jamais écouté avec un suivi qui marche : supprimé', () => {
  assert.equal(fate(row(), now), 'delete');
});

test('suivi coupé puis rétabli : le délai repart de la coupure', () => {
  assert.equal(fate(row({ downloadedAt: now - 20 * DAY, gapAt: now - 2 * DAY }), now), 'wait');
  assert.equal(fate(row({ downloadedAt: now - 20 * DAY, gapAt: now - 7 * DAY }), now), 'delete');
});

test('écouté en entier : rangé, même suivi coupé', () => {
  assert.equal(fate(row({ fullListens: 2, pause: 'access' }), now), 'library');
  assert.equal(fate(row({ fullListens: 1 }), now), 'wait');
  assert.equal(fate(row({ fullListens: 1, downloadedAt: now - 14 * DAY }), now), 'library');
});

test('cartes non triées : récentes d’abord, dans leur ordre, moitié au plus', () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `vieux${i}`, created_at: 1, position: i })),
    ...Array.from({ length: 5 }, (_, i) => ({ id: `neuf${i}`, created_at: 2, position: 4 - i })),
  ];
  const out = carryOver(rows, 20);
  assert.equal(out.length, 10);
  assert.deepEqual(out.slice(0, 6).map((r) => r.id), ['neuf4', 'neuf3', 'neuf2', 'neuf1', 'neuf0', 'vieux0']);
  assert.deepEqual(carryOver([], 20), []);
});
