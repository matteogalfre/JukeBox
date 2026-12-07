// Règles de goût (src/lib/gout.ts) : npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocate, DAY, decay, genreFactor, isBlocked, isRecent, rotate, verdictScore, weightedSample, type SourceStat } from '../src/lib/gout.ts';
import { inWaves } from '../src/lib/vagues.ts';

const base = { decision: 'keep', heardS: 20, youtube: false, outcome: null, fullListens: 0 };

test('un titre rangé après deux écoutes vaut bien plus qu’un simple « je garde »', () => {
  const kept = verdictScore(base);
  const loved = verdictScore({ ...base, fullListens: 2, outcome: 'library' });
  assert.equal(kept, 1);
  assert.equal(loved, 3.5);
});

test('passer au bout de 3 s pèse plus lourd que passer après tout l’extrait', () => {
  const fast = verdictScore({ ...base, decision: 'reject', heardS: 3 });
  const slow = verdictScore({ ...base, decision: 'reject', heardS: 29 });
  assert.ok(fast < slow);
  assert.equal(fast, -1.5);
  assert.equal(slow, -0.5);
});

test('ouvrir sur YouTube adoucit un « non »', () => {
  assert.equal(verdictScore({ ...base, decision: 'reject', heardS: 10, youtube: true }), -0.5);
});

test('gardé mais jamais écouté puis supprimé : presque neutre', () => {
  assert.equal(verdictScore({ ...base, outcome: 'deleted' }), 0.5);
});

test('les anciens tris comptent moitié moins après la demi-vie', () => {
  const now = Date.now();
  assert.equal(decay(now, 45, now), 1);
  assert.ok(Math.abs(decay(now - 45 * DAY, 45, now) - 0.5) < 1e-9);
});

test('facteur de genre borné', () => {
  assert.equal(genreFactor(0, 0), 1);
  assert.equal(genreFactor(0, 50), 0.2);
  assert.equal(genreFactor(50, 0), 1.8);
});

test('artiste bloqué seulement s’il est nettement plus passé que gardé', () => {
  assert.equal(isBlocked(0, 1.5), false);
  assert.equal(isBlocked(0, 2), true);
  assert.equal(isBlocked(1, 2.5), false);
});

test('le tirage garde la tête et varie le reste', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ id: i, w: 20 - i }));
  const seen = new Set<number>();
  for (let k = 0; k < 30; k++) {
    const out = rotate(items, (x) => x.w, 3, 8, 12);
    assert.equal(out.length, 8);
    assert.deepEqual(out.slice(0, 3).map((x) => x.id), [0, 1, 2]);
    assert.equal(new Set(out.map((x) => x.id)).size, 8);
    out.slice(3).forEach((x) => { assert.ok(x.id >= 3 && x.id < 15); seen.add(x.id); });
  }
  assert.ok(seen.size > 5, 'le reste doit tourner');
});

test('les gros poids sortent plus souvent', () => {
  const items = [{ id: 'fort', w: 10 }, { id: 'faible', w: 1 }];
  let fort = 0;
  for (let k = 0; k < 2000; k++) if (weightedSample(items, (x) => x.w, 1)[0].id === 'fort') fort++;
  assert.ok(fort > 1700);
});

const sources = (over: Partial<Record<string, Partial<SourceStat>>> = {}): SourceStat[] =>
  (['artists', 'tracks', 'exploration', 'new_releases', 'adventure'] as const).map((source, i) => ({
    source, base: [45, 25, 15, 10, 5][i], shown: 0, kept: 0, available: true, ...over[source],
  }));

test('sans historique, les parts de départ sont respectées et chaque source a sa place', () => {
  const a = allocate(14, sources());
  assert.equal([...a.values()].reduce((x, y) => x + y, 0), 14);
  assert.ok((a.get('artists') ?? 0) > (a.get('tracks') ?? 0));
  for (const s of ['artists', 'tracks', 'exploration', 'new_releases', 'adventure'] as const) assert.ok((a.get(s) ?? 0) >= 1, s);
});

test('une source que tu gardes beaucoup gagne des places, une que tu passes en perd', () => {
  const before = allocate(14, sources());
  const after = allocate(14, sources({ tracks: { shown: 30, kept: 24 }, artists: { shown: 60, kept: 12 } }));
  assert.ok((after.get('tracks') ?? 0) > (before.get('tracks') ?? 0));
  assert.ok((after.get('artists') ?? 0) < (before.get('artists') ?? 0));
  assert.equal([...after.values()].reduce((x, y) => x + y, 0), 14);
});

test('trois titres ne suffisent pas à tout chambouler', () => {
  const a = allocate(14, sources({ adventure: { shown: 3, kept: 3 } }));
  assert.ok((a.get('adventure') ?? 0) <= 2);
});

test('une source indisponible ne reçoit rien', () => {
  const a = allocate(14, sources({ exploration: { available: false } }));
  assert.equal(a.get('exploration'), undefined);
  assert.equal([...a.values()].reduce((x, y) => x + y, 0), 14);
});

test('nouveauté : sortie récente, mais pas un album annoncé pour plus tard', () => {
  const now = Date.parse('2026-12-07');
  assert.equal(isRecent('2026-11-27', 45, now), true);
  assert.equal(isRecent('2026-09-01', 45, now), false);
  assert.equal(isRecent('2027-01-15', 45, now), false);
  assert.equal(isRecent('pas une date', 45, now), false);
});

test('par vagues : préparé en parallèle, examiné dans l’ordre, arrêt dès que c’est assez', async () => {
  const seen: number[] = [];
  let prepared = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  await inWaves([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], {
    size: 4,
    prep: async (n) => {
      prepared++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10 - n));
      inFlight--;
      return n % 3 === 0 ? null : n * 10;
    },
    use: (n, v) => { seen.push(v); return seen.length >= 4; },
  });
  assert.deepEqual(seen, [10, 20, 40, 50]);
  assert.equal(maxInFlight, 4);
  assert.equal(prepared, 8);
});
