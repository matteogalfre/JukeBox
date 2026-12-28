// Le cycle de la semaine : propositions du lundi, tri, téléchargements, ménage.
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import Ecoute from '../../modules/ecoute';
import Telechargeur, { type DownloadJob } from '../../modules/telechargeur';
import { DEMO } from '../data/demo';
import { artistCache, db, getMeta, memo, purgeCache, setMeta, transaction, type Decision, type ProposalRow } from './db';
import * as dz from './deezer';
import { importListens, syncLibrary, syncPlaylists } from './ecoutes';
import { tr } from './i18n';
import { allocate, decay, genreFactor, isBlocked, liked, listenValue, rotate, verdictScore, type Source } from './gout';
import { submitListens } from './listenbrainz';
import { artistKey, trackKey, weekKey } from './norm';
import { carryOver, fate, pauseReason, type Pause } from './menage';
import { newReleases } from './nouveautes';
import { recommend, type Feedback, type Proposal, type Seed } from './reco';
import { exploration, similarTracks, type TrackRef } from './titres';

/** Titres par sélection, au choix dans les réglages. */
export const COUNT_CHOICES = [15, 20, 25] as const;
const DEFAULT_COUNT = 20;
export const SEARCH_COUNT = 10;
export const KNOWN_SHARE = 0.3;
export const WIFI_ONLY = true;
// Dossier réel sur le téléphone : ne se traduit pas.
const LIBRARY_DIR = 'Music/JukeBox';
const DAY = 24 * 3600 * 1000;

/** Pas de module natif (web, Expo Go) : propositions de démonstration, rien n'est téléchargé. */
export const demoMode = !Ecoute || Platform.OS === 'web';

/** Nombre de titres de la sélection du lundi (réglable : 15, 20 ou 25). */
export async function weeklyCount(): Promise<number> {
  const n = Number(await getMeta('weekly_count'));
  return (COUNT_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_COUNT;
}

export async function setWeeklyCount(n: number) {
  await setMeta('weekly_count', String(n));
}

type Taste = {
  artist_key: string; artist: string; genre: string | null; title: string; track_key: string;
  score: number; decided_at: number; origin: Source;
};

// Les notes de tri servent quatre fois pendant une préparation : on les garde quelques secondes.
let tastesCache: { at: number; value: Promise<Taste[]> } | null = null;

/**
 * Tes titres triés, chacun avec sa note (voir gout.ts) : garder, passer vite ou lentement,
 * YouTube, écoutes complètes ensuite, rangé ou supprimé le lundi. Les vieux tris comptent moins
 * (moitié au bout de 45 jours).
 */
export function tastes(): Promise<Taste[]> {
  if (tastesCache && Date.now() - tastesCache.at < 30_000) return tastesCache.value;
  const value = readTastes();
  tastesCache = { at: Date.now(), value };
  value.catch(() => (tastesCache = null));
  return value;
}

async function readTastes(): Promise<Taste[]> {
  const d = await db();
  const rows = await d.getAllAsync<{
    artist_key: string; artist: string; genre: string | null; title: string; track_key: string; decision: string;
    decided_at: number; heard_s: number | null; youtube: number | null; outcome: string | null; full: number; origin: string | null;
  }>(
    `SELECT p.artist_key, p.artist, p.genre, p.title, p.track_key, p.decision, p.decided_at, p.heard_s, p.youtube, p.outcome, p.origin,
            (SELECT COUNT(*) FROM listens l WHERE l.track_key = p.track_key AND l.kind = 'listen' AND l.started_at >= p.decided_at) AS full
       FROM proposals p
      WHERE p.decision IS NOT NULL AND p.decided_at >= ? AND p.artist_key != ''`,
    Date.now() - 180 * DAY,
  );
  return rows.map((r) => ({
    artist_key: r.artist_key,
    artist: r.artist,
    genre: r.genre,
    title: r.title,
    track_key: r.track_key,
    decided_at: r.decided_at,
    origin: (r.origin ?? 'artists') as Source,
    score:
      verdictScore({ decision: r.decision, heardS: r.heard_s, youtube: !!r.youtube, outcome: r.outcome, fullListens: r.full }) *
      decay(r.decided_at, 45),
  }));
}

/** Tes écoutes Samsung Music par artiste, les récentes d'abord (moitié du poids au bout de 4 semaines). */
async function listenScores(days: number, halfLife: number) {
  const rows = await (await db()).getAllAsync<{ artist_key: string; artist: string; track_key: string; title: string; kind: string; started_at: number }>(
    "SELECT artist_key, artist, track_key, title, kind, started_at FROM listens WHERE started_at >= ? AND artist_key != ''",
    Date.now() - days * DAY,
  );
  const artists = new Map<string, { name: string; score: number; n: number }>();
  const tracks = new Map<string, { artist: string; title: string; score: number }>();
  for (const r of rows) {
    const w = decay(r.started_at, halfLife);
    const a = artists.get(r.artist_key) ?? { name: r.artist, score: 0, n: 0 };
    a.score += listenValue(r.kind) * w;
    if (r.kind === 'listen') a.n += 1;
    artists.set(r.artist_key, a);
    if (r.kind === 'listen') {
      const t = tracks.get(r.track_key) ?? { artist: r.artist, title: r.title, score: 0 };
      t.score += w;
      tracks.set(r.track_key, t);
    }
  }
  return { artists, tracks };
}

/**
 * Artistes « graines ». Tes écoutes prennent le dessus progressivement : à 0 écoute, c'est la
 * musique du téléphone ; à partir de 40 écoutes complètes, ce sont surtout tes écoutes.
 * Les découvertes que tu as aimées (gardées, réécoutées, rangées) pèsent aussi.
 */
export async function seeds(): Promise<{ seeds: Seed[]; listenShare: number }> {
  const d = await db();
  const { artists: listened } = await listenScores(120, 28);
  const owned = await d.getAllAsync<{ artist_key: string; artist: string; n: number }>(
    `SELECT artist_key, MAX(artist) AS artist, COUNT(*) AS n FROM library
      WHERE artist_key != '' GROUP BY artist_key`,
  );
  const inPlaylists = await d.getAllAsync<{ playlist: string; artist_key: string; artist: string }>(
    "SELECT playlist, artist_key, artist FROM playlist_tracks WHERE artist_key != ''",
  );
  const liked = new Map<string, { name: string; score: number }>();
  for (const t of await tastes()) {
    if (t.score <= 0) continue;
    const e = liked.get(t.artist_key) ?? { name: t.artist, score: 0 };
    e.score += t.score;
    liked.set(t.artist_key, e);
  }
  const totalListens = [...listened.values()].reduce((a, r) => a + r.n, 0);
  const listenShare = Math.min(1, totalListens / 40);
  const ownedTotal = owned.reduce((a, r) => a + r.n, 0) || 1;
  const listenTotal = [...listened.values()].reduce((a, r) => a + Math.max(0, r.score), 0) || 1;
  const likedTotal = [...liked.values()].reduce((a, e) => a + e.score, 0) || 1;
  const map = new Map<string, Seed>();
  const add = (key: string, name: string, w: number) => {
    const s = map.get(key) ?? { key, name, weight: 0 };
    s.weight += w;
    map.set(key, s);
  };
  // Tes playlists (hors fourre-tout) pèsent plus que la simple présence sur le téléphone ;
  // une playlist « Favoris » compte triple.
  const plScore = new Map<string, { name: string; n: number }>();
  for (const r of inPlaylists) {
    if (IGNORED_PLAYLIST.test(r.playlist)) continue;
    const e = plScore.get(r.artist_key) ?? { name: r.artist, n: 0 };
    e.n += FAVORITES.test(r.playlist) ? 3 : 1;
    plScore.set(r.artist_key, e);
  }
  const plTotal = [...plScore.values()].reduce((a, e) => a + e.n, 0);
  const ownedFactor = plTotal ? 0.3 : 1;
  // Chaque source est normalisée : 4 écoutes pèsent vite plus que 300 titres sur le téléphone.
  for (const r of owned) add(r.artist_key, r.artist, ownedFactor * (1 - listenShare * 0.85) * (r.n / ownedTotal));
  for (const [key, e] of plScore) add(key, e.name, (1 - listenShare * 0.6) * (e.n / plTotal));
  for (const [key, r] of listened) add(key, r.name, (0.3 + listenShare) * (r.score / listenTotal) * 2);
  // Tes coups de cœur du tri : autant qu'une bonne partie de tes écoutes dès qu'il y en a quelques-uns.
  const likedWeight = Math.min(0.8, liked.size * 0.1);
  for (const [key, e] of liked) add(key, e.name, likedWeight * (e.score / likedTotal));
  return { seeds: [...map.values()].filter((s) => s.weight > 0), listenShare };
}

// Playlists automatiques (créées par le lecteur ou une appli de téléchargement) : pas un style.
const IGNORED_PLAYLIST = /^(auto\b|snaptube)/i;
const FAVORITES = /favori|favourite|favorite/i;

/** Ce que tu as gardé ou passé au tri, par artiste et par genre (notes de gout.ts). */
export async function feedback(): Promise<Feedback> {
  const fb: Feedback = { artistKeep: new Map(), artistReject: new Map(), genreFactor: new Map() };
  const genres = new Map<string, { keep: number; reject: number }>();
  for (const t of await tastes()) {
    const liked = t.score > 0;
    const map = liked ? fb.artistKeep : fb.artistReject;
    map.set(t.artist_key, (map.get(t.artist_key) ?? 0) + Math.abs(t.score));
    if (t.genre) {
      const g = genres.get(t.genre) ?? { keep: 0, reject: 0 };
      if (liked) g.keep += t.score; else g.reject -= t.score;
      genres.set(t.genre, g);
    }
  }
  for (const [g, c] of genres) fb.genreFactor.set(g, genreFactor(c.keep, c.reject));
  return fb;
}

/** Par source : titres triés et titres aimés ces 120 derniers jours. */
async function sourceStats(): Promise<Map<Source, { shown: number; kept: number }>> {
  const out = new Map<Source, { shown: number; kept: number }>();
  const since = Date.now() - 120 * DAY;
  for (const t of await tastes()) {
    if (t.decided_at < since) continue;
    const e = out.get(t.origin) ?? { shown: 0, kept: 0 };
    e.shown += 1;
    if (liked(t.score)) e.kept += 1;
    out.set(t.origin, e);
  }
  return out;
}

/** Artistes passés nettement plus souvent que gardés : plus proposés comme nouveaux. */
function blocked(fb: Feedback): Set<string> {
  const out = new Set<string>();
  for (const [key, reject] of fb.artistReject) if (isBlocked(fb.artistKeep.get(key) ?? 0, reject)) out.add(key);
  return out;
}

async function exclusions() {
  const d = await db();
  const lib = await d.getAllAsync<{ track_key: string; artist_key: string }>('SELECT track_key, artist_key FROM library');
  const prop = await d.getAllAsync<{ id: string; track_key: string; artist_key: string; created_at: number; decision: string | null }>(
    'SELECT id, track_key, artist_key, created_at, decision FROM proposals',
  );
  const ownedTitles = new Map<string, string[]>();
  for (const r of lib) {
    const [artist, title] = r.track_key.split('|');
    if (!artist || !title) continue;
    ownedTitles.set(artist, [...(ownedTitles.get(artist) ?? []), title]);
  }
  // Artistes passés ces 4 dernières semaines : place aux autres. Une carte pas encore triée ne
  // compte pas contre son artiste.
  const recentArtists = new Map<string, number>();
  for (const r of prop) {
    if (r.created_at < Date.now() - 28 * DAY || r.decision !== 'reject') continue;
    recentArtists.set(r.artist_key, (recentArtists.get(r.artist_key) ?? 0) + 1);
  }
  return {
    ownedTitles,
    ownedTracks: new Set(lib.map((r) => r.track_key)),
    ownedArtists: new Set(lib.map((r) => r.artist_key).filter(Boolean)),
    excludedTracks: new Set(prop.map((r) => r.track_key)),
    excludedIds: new Set(prop.map((r) => r.id)),
    recentArtists,
  };
}

type Leftover = { id: string; artist_key: string; created_at: number; position: number };

/** Cartes des sélections du lundi passées (4 semaines au plus) jamais triées. */
async function leftovers(): Promise<Leftover[]> {
  return (await db()).getAllAsync<Leftover>(
    "SELECT id, artist_key, created_at, position FROM proposals WHERE source = 'weekly' AND decision IS NULL AND created_at >= ?",
    Date.now() - 28 * DAY,
  );
}

/** `carried` : cartes déjà en base, remises en tête de cette fournée. */
async function save(batch: string, source: 'weekly' | 'search', list: Proposal[], carried: Leftover[] = []) {
  const now = Date.now();
  await transaction(async (d) => {
    for (const [i, c] of carried.entries()) {
      await d.runAsync('UPDATE proposals SET batch = ?, position = ? WHERE id = ?', batch, i, c.id);
    }
    for (const [i, p] of list.entries()) {
      await d.runAsync(
        `INSERT OR IGNORE INTO proposals (id, batch, source, position, created_at, title, artist, artist_key, track_key,
           album, duration_s, cover, cover_medium, genre, reason, kind, deezer_artist_id, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        p.id, batch, source, carried.length + i, now, p.title, p.artist, p.artistKey, p.trackKey, p.album, p.durationS,
        p.cover, p.coverMedium, p.genre, p.reason, p.kind, p.deezerArtistId, p.source,
      );
    }
  });
}

function exclude(ex: Awaited<ReturnType<typeof exclusions>>, list: Proposal[]) {
  for (const p of list) {
    ex.excludedIds.add(p.id);
    ex.excludedTracks.add(p.trackKey);
  }
}

/** Les titres « tu connais » répartis à peu près tous les trois titres. */
function interleave(fresh: Proposal[], known: Proposal[]): Proposal[] {
  const out: Proposal[] = [];
  const step = known.length ? Math.max(2, Math.floor((fresh.length + known.length) / known.length)) : 0;
  let k = 0;
  for (const p of fresh) {
    out.push(p);
    if (step && out.length % step === step - 1 && k < known.length) out.push(known[k++]);
  }
  while (k < known.length) out.push(known[k++]);
  return out;
}

/** Tes titres préférés du moment : écoutés en entier récemment, ou découvertes que tu as aimées. */
async function favoriteTracks(): Promise<TrackRef[]> {
  const { tracks } = await listenScores(90, 28);
  const all = new Map<string, TrackRef>();
  for (const t of tracks.values()) {
    if (!t.artist || !t.title) continue;
    all.set(trackKey(t.artist, t.title), { artist: t.artist, title: t.title, weight: t.score });
  }
  for (const t of await tastes()) {
    if (t.score <= 0) continue;
    const e = all.get(t.track_key) ?? { artist: t.artist, title: t.title, weight: 0 };
    e.weight += t.score;
    all.set(t.track_key, e);
  }
  const sorted = [...all.values()].sort((a, b) => b.weight - a.weight);
  return rotate(sorted, (t) => t.weight, 2, 6, 14);
}

/** Les genres de tes artistes (d'après le cache, sans réseau) : pour écarter le hors-sujet. */
async function yourGenres(seedList: Seed[]): Promise<Set<string> | null> {
  const out = new Set<string>();
  for (const s of [...seedList].sort((a, b) => b.weight - a.weight).slice(0, 30)) {
    const g = (await artistCache.get(s.key))?.genre;
    if (g) out.add(g);
  }
  return out.size >= 2 ? out : null;
}

function shuffle<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Parts de départ des sources de nouveautés (ajustées ensuite à ce que tu gardes). */
const SOURCE_BASE: Partial<Record<Source, number>> = { artists: 45, tracks: 25, exploration: 15, new_releases: 10, adventure: 5 };

async function generate(batch: string, onProgress?: (m: string) => void) {
  let list: Proposal[];
  let carried: Leftover[] = [];
  if (demoMode) {
    list = DEMO;
  } else {
    const say = onProgress ?? (() => undefined);
    say(tr('Lecture de tes écoutes', 'Reading your listens'));
    const [{ seeds: s }, ex, fb, refs, lbUser, stats, wanted, unsorted] = await Promise.all([
      seeds(), exclusions(), feedback(), favoriteTracks(), getMeta('lb_user'), sourceStats(), weeklyCount(), leftovers(),
    ]);
    if (!s.length) throw new Error(tr("Aucun artiste trouvé sur le téléphone. Vérifie l'accès à ta musique dans les réglages.", 'No artists found on the phone. Check music access in Settings.'));
    // Les cartes que tu n'as pas eu le temps de trier reviennent en tête, et comptent dans le total.
    carried = carryOver(unsorted, wanted);
    const total = wanted - carried.length;
    const block = blocked(fb);
    for (const c of carried) block.add(c.artist_key); // pas deux fois le même artiste
    const base = { ...ex, feedback: fb, blockedArtists: block, cache: artistCache, memo };
    const quiet = { ...base, onProgress: undefined };

    // 30 % de titres d'artistes que tu as déjà ; le reste réparti entre les sources de
    // nouveautés, chacune d'autant plus présente que tu gardes ce qu'elle propose.
    const knownCount = Math.round(total * KNOWN_SHARE);
    const available: Partial<Record<Source, boolean>> = { tracks: refs.length >= 3, exploration: !!lbUser };
    const share = allocate(
      total - knownCount,
      (Object.keys(SOURCE_BASE) as Source[]).map((source) => ({
        source,
        base: SOURCE_BASE[source] ?? 0,
        shown: stats.get(source)?.shown ?? 0,
        kept: stats.get(source)?.kept ?? 0,
        available: available[source] ?? true,
      })),
    );
    const n = (k: Source) => share.get(k) ?? 0;

    // Toutes les sources en même temps : chaque service avance à son rythme (voir http.ts).
    say(tr('Recherche de titres pour toi', 'Finding tracks for you'));
    const mainCount = knownCount + n('artists') + n('adventure');
    const [main, sim, expl, fresh] = await Promise.all([
      recommend({ ...base, onProgress, seeds: s, count: mainCount, knownShare: knownCount / mainCount, adventure: n('adventure') }).catch(() => [] as Proposal[]),
      similarTracks(quiet, refs, n('tracks'), await yourGenres(s)).catch(() => [] as Proposal[]),
      lbUser ? exploration(quiet, lbUser, n('exploration')).catch(() => [] as Proposal[]) : Promise.resolve([] as Proposal[]),
      newReleases(quiet, s.slice().sort((a, b) => b.weight - a.weight).slice(0, 24), n('new_releases')).catch(() => [] as Proposal[]),
    ]);

    // Deux sources peuvent tomber sur le même titre : on garde le premier.
    const seen = new Set<string>();
    const picked: Proposal[] = [];
    for (const p of [...main, ...sim, ...expl, ...fresh]) {
      if (seen.has(p.trackKey) || seen.has(p.id)) continue;
      seen.add(p.trackKey);
      seen.add(p.id);
      picked.push(p);
    }
    exclude(ex, picked);
    // Une source a donné moins que prévu (pas de nouveauté ce mois-ci…) : les artistes proches complètent.
    if (picked.length < total) {
      const more = await recommend({ ...base, seeds: s, count: total - picked.length, knownShare: 0 }).catch(() => [] as Proposal[]);
      exclude(ex, more);
      picked.push(...more);
    }
    const known = picked.filter((p) => p.source === 'known');
    list = interleave(shuffle(picked.filter((p) => p.source !== 'known')), known).slice(0, total);
  }
  if (!list.length) throw new Error(tr('Pas de titre trouvé pour le moment. Vérifie ta connexion.', 'No tracks found for now. Check your connection.'));
  await save(batch, 'weekly', list, carried);
  await setMeta('batch_current', batch);
}

/** La sélection en cours : celle du lundi, ou la dernière régénérée cette semaine. */
export async function ensureWeek(onProgress?: (m: string) => void): Promise<string> {
  const week = weekKey();
  if ((await getMeta('batch_week')) === week) {
    const current = await getMeta('batch_current');
    return current && current.startsWith(week) ? current : week;
  }

  if (demoMode) await demoListens();
  onProgress?.(tr('Rangement de la semaine passée', 'Tidying up last week'));
  await refresh(true);
  await cleanup();
  await purgeCache().catch(() => undefined);
  await generate(week, onProgress);
  await setMeta('batch_week', week);
  return week;
}

/** Aperçu web : un mois d'écoutes inventées à partir des titres de démo, pour l'écran Stats. */
async function demoListens() {
  const d = await db();
  if ((await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM listens'))?.n) return;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const now = Date.now();
  await transaction(async (d) => {
    for (let i = 0; i < 160; i++) {
      // Les premiers titres reviennent plus souvent, surtout le soir et le week-end.
      const p = DEMO[Math.floor(Math.pow(rand(), 1.8) * DEMO.length)];
      const day = Math.floor(rand() * 28);
      const hour = [8, 12, 18, 19, 20, 21, 22, 23][Math.floor(rand() * 8)];
      const at = new Date(now - day * DAY);
      at.setHours(hour, Math.floor(rand() * 60));
      const durationMs = p.durationS * 1000;
      const kind = rand() < 0.8 ? 'listen' : 'skip';
      const played = kind === 'listen' ? durationMs : 12_000;
      await d.runAsync(
        `INSERT INTO listens (started_at, ended_at, title, artist, album, duration_ms, played_ms, pkg, kind, artist_key, track_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'demo', ?, ?, ?)`,
        at.getTime(), at.getTime() + played, p.title, p.artist, p.album, durationMs, played, kind, p.artistKey, p.trackKey,
      );
    }
  });
}

/** Nouvelle sélection à la demande, en tenant compte du tri déjà fait. */
export async function regenerate(onProgress?: (m: string) => void): Promise<string> {
  // Écoutes et téléchargements relus ; la bibliothèque et les playlists seulement si > 10 min.
  await refresh();
  const batch = `${weekKey()}+${Date.now()}`;
  await generate(batch, onProgress);
  return batch;
}

/** Découverte à la demande à partir d'un artiste ou d'un titre tapé. */
export async function discover(query: string, onProgress?: (m: string) => void): Promise<string> {
  const batch = `search-${Date.now()}`;
  let list: Proposal[];
  if (demoMode) {
    // Identifiants propres à la recherche, sinon la base les prend pour ceux du lundi.
    list = [...DEMO.slice(3), ...DEMO.slice(0, 3)].slice(0, SEARCH_COUNT).map((p) => ({ ...p, id: `${p.id}-${batch}`, trackKey: `${p.trackKey}-${batch}` }));
  } else {
    onProgress?.(tr(`Recherche de ${query}`, `Searching for ${query}`));
    const found = await dz.searchAny(query);
    const artist = found.artists.find((a) => artistKey(a.name) === artistKey(query)) ?? found.tracks[0]?.artist ?? found.artists[0];
    if (!artist) throw new Error(tr(`Aucun artiste ne correspond à « ${query} ».`, `No artist matches “${query}”.`));
    const ex = await exclusions();
    const fb = await feedback();
    const block = blocked(fb);
    block.delete(artistKey(artist.name));
    list = await recommend({
      seeds: [{ key: artistKey(artist.name), name: artist.name, weight: 1 }],
      ...ex,
      ownedArtists: new Set([...ex.ownedArtists].filter((k) => k !== artistKey(artist.name))),
      blockedArtists: block,
      feedback: fb,
      cache: artistCache,
      memo,
      count: SEARCH_COUNT,
      knownShare: 0,
      seedTracks: 2,
      onProgress,
    });
  }
  if (!list.length) throw new Error(tr('Pas assez de titres proches pour cet artiste.', 'Not enough similar tracks for this artist.'));
  await save(batch, 'search', list);
  return batch;
}

export async function pending(batch: string): Promise<ProposalRow[]> {
  return (await db()).getAllAsync<ProposalRow>(
    'SELECT * FROM proposals WHERE batch = ? AND decision IS NULL ORDER BY position',
    batch,
  );
}

export async function batchRows(batch: string): Promise<ProposalRow[]> {
  return (await db()).getAllAsync<ProposalRow>('SELECT * FROM proposals WHERE batch = ? ORDER BY position', batch);
}

/** Lien d'extrait frais : ceux de Deezer expirent au bout de quelques heures. */
export async function previewUrl(id: string): Promise<string | null> {
  if (demoMode) return DEMO.find((p) => id === p.id || id.startsWith(`${p.id}-`))?.preview ?? null;
  return (await dz.track(id))?.preview ?? null;
}

export async function decide(row: ProposalRow, decision: Decision, signal?: { heardS: number; youtube: boolean }) {
  const d = await db();
  await d.runAsync(
    'UPDATE proposals SET decision = ?, decided_at = ?, heard_s = ?, youtube = ? WHERE id = ?',
    decision, Date.now(), signal?.heardS ?? null, signal ? Number(signal.youtube) : null, row.id,
  );
  if (decision === 'keep') await enqueue(row);
}

async function enqueue(row: ProposalRow) {
  const d = await db();
  if (!Telechargeur) return;
  // Année, numéro de piste et grande pochette pour les tags du fichier.
  let full: dz.DzTrack | null = null;
  try { full = await dz.track(row.id); } catch { /* tags plus pauvres, tant pis */ }
  const job: DownloadJob = {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: full?.album?.title ?? row.album,
    year: (full?.release_date ?? '').slice(0, 4),
    trackNumber: full?.track_position ?? 0,
    durationS: full?.duration ?? row.duration_s,
    coverUrl: full?.album?.cover_xl ?? row.cover,
  };
  Telechargeur.enqueue(JSON.stringify(job), WIFI_ONLY);
  await d.runAsync("UPDATE proposals SET dl_status = 'queued', dl_error = NULL WHERE id = ?", row.id);
}

/** Les titres mis en file par l'ancienne version (contrainte de stockage) sont relancés une fois. */
async function requeueOnce() {
  if ((await getMeta('requeue_v2')) === 'ok' || !Telechargeur) return;
  const rows = await (await db()).getAllAsync<ProposalRow>("SELECT * FROM proposals WHERE dl_status = 'queued'");
  for (const r of rows) await enqueue(r).catch(() => undefined);
  await setMeta('requeue_v2', 'ok');
}

export async function retry(row: ProposalRow) {
  await enqueue(row);
}

// Un rafraîchissement à la fois : l'écran Semaine en lance un à l'ouverture pendant que la
// sélection du lundi lance le sien. Le second attend la fin du premier.
let refreshing: Promise<void> = Promise.resolve();

/** Relit les écoutes et les téléchargements ; la bibliothèque et les playlists toutes les 10 min. */
export function refresh(force = false): Promise<void> {
  const run = () => doRefresh(force);
  const p = refreshing.then(run, run);
  refreshing = p.catch(() => undefined);
  return p;
}

async function doRefresh(force: boolean) {
  if (demoMode) return;
  // Suivi coupé en ce moment : noté, pour que le ménage laisse ensuite une vraie semaine d'écoute.
  if (Ecoute && !Ecoute.hasAccess()) await setMeta('tracking_gap_at', String(Date.now()));
  await importListens();
  await sendToListenBrainz().catch(() => undefined);
  await syncDownloads();
  await requeueOnce();
  const last = Number((await getMeta('lib_sync')) ?? 0);
  if (force || Date.now() - last > 10 * 60 * 1000) {
    await syncLibrary();
    await syncPlaylists().catch(() => 0);
    await setMeta('lib_sync', String(Date.now()));
  }
}

/** Compte ListenBrainz relié : on lui envoie les écoutes complètes pas encore envoyées. */
async function sendToListenBrainz() {
  const token = await getMeta('lb_token');
  if (!token) return;
  const d = await db();
  let last = Number((await getMeta('lb_sent_id')) ?? 0);
  for (;;) {
    const rows = await d.getAllAsync<{ id: number; started_at: number; artist: string; title: string; album: string; duration_ms: number; pkg: string }>(
      "SELECT id, started_at, artist, title, album, duration_ms, pkg FROM listens WHERE id > ? AND kind = 'listen' AND artist != '' ORDER BY id LIMIT 500",
      last,
    );
    if (!rows.length) return;
    await submitListens(
      token,
      rows.map((r) => ({
        listenedAt: r.started_at,
        artist: r.artist,
        title: r.title,
        album: r.album ?? '',
        durationMs: r.duration_ms ?? 0,
        player: r.pkg === 'com.sec.android.app.music' ? 'Samsung Music' : r.pkg,
      })),
    );
    last = rows[rows.length - 1].id;
    await setMeta('lb_sent_id', String(last));
  }
}

async function syncDownloads() {
  if (!Telechargeur) return;
  const text = Telechargeur.drainResults();
  if (!text) return;
  const d = await db();
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const r = JSON.parse(line) as { id: string; ok: boolean; final?: boolean; uri?: string; error?: string; at: number };
      if (!r.ok && r.final === false) {
        // Essai raté, un autre est prévu : on garde l'erreur pour l'afficher.
        await d.runAsync('UPDATE proposals SET dl_error = ? WHERE id = ?', r.error ?? tr('Erreur', 'Error'), r.id);
        continue;
      }
      if (r.ok) {
        await d.runAsync("UPDATE proposals SET dl_status = 'done', uri = ?, dl_at = ?, dl_error = NULL WHERE id = ?", r.uri ?? null, r.at, r.id);
      } else {
        await d.runAsync("UPDATE proposals SET dl_status = 'failed', dl_error = ? WHERE id = ?", r.error ?? tr('Erreur', 'Error'), r.id);
      }
    } catch { /* ligne illisible */ }
  }
}

/**
 * Ménage du lundi, pour les découvertes téléchargées depuis au moins 6 jours (règles dans
 * menage.ts). Rien n'est supprimé quand le suivi des écoutes ne marche pas : tout aurait l'air
 * « jamais écouté ». `paused` dit pourquoi, s'il y avait quelque chose à supprimer.
 */
export async function cleanup(): Promise<{ kept: number; deleted: number; paused: Pause | null }> {
  const res = { kept: 0, deleted: 0, paused: null as Pause | null };
  if (!Telechargeur || !Ecoute) return res;
  const d = await db();
  const last = await d.getFirstAsync<{ at: number | null }>('SELECT MAX(ended_at) AS at FROM listens');
  const pause = pauseReason(Ecoute.hasAccess(), last?.at ?? null);
  if (pause) await setMeta('tracking_gap_at', String(Date.now()));
  const gapAt = Number((await getMeta('tracking_gap_at')) ?? 0);
  const rows = await d.getAllAsync<ProposalRow>(
    "SELECT * FROM proposals WHERE dl_status = 'done' AND outcome IS NULL AND uri IS NOT NULL AND dl_at < ?",
    Date.now() - 6 * DAY,
  );
  for (const row of rows) {
    const c = await d.getFirstAsync<{ full: number }>(
      "SELECT COUNT(*) AS full FROM listens WHERE track_key = ? AND kind = 'listen' AND started_at >= ?",
      row.track_key, row.dl_at ?? 0,
    );
    const fullListens = c?.full ?? 0;
    const what = fate({ downloadedAt: row.dl_at ?? 0, fullListens, pause, gapAt });
    if (what === 'library') {
      await Telechargeur.moveMedia(row.uri!, LIBRARY_DIR);
      await d.runAsync("UPDATE proposals SET outcome = 'library', outcome_at = ? WHERE id = ?", Date.now(), row.id);
      res.kept += 1;
    } else if (what === 'delete') {
      await Telechargeur.deleteMedia(row.uri!);
      await d.runAsync("UPDATE proposals SET outcome = 'deleted', outcome_at = ? WHERE id = ?", Date.now(), row.id);
      res.deleted += 1;
    } else if (pause && fullListens === 0) {
      res.paused = pause;
    }
  }
  await setMeta('cleanup_paused', res.paused ?? '');
  return res;
}

/** Le dernier ménage a-t-il épargné des titres faute de suivi fiable ? (pour prévenir à l'écran) */
export async function cleanupPaused(): Promise<Pause | null> {
  return ((await getMeta('cleanup_paused')) || null) as Pause | null;
}

/**
 * Au lancement : (re)programme le rappel du lundi si l'autorisation est déjà donnée. Sans ça, un
 * rappel d'une ancienne version garde son ancien texte, et il manque après une restauration.
 */
export async function ensureMonday() {
  if (Platform.OS === 'web' || !(await Notifications.getPermissionsAsync()).granted) return;
  if (!(await Notifications.getAllScheduledNotificationsAsync()).length) await setMeta('notif_v2', '');
  await scheduleMonday();
}

export async function scheduleMonday() {
  if (Platform.OS === 'web') return;
  // v2 : le texte ne donne plus le nombre de titres (il se règle maintenant).
  if ((await getMeta('notif_v2')) === 'ok') return;
  const perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) return;
  await Notifications.setNotificationChannelAsync('lundi', {
    name: tr('Sélection du lundi', 'Monday picks'),
    importance: Notifications.AndroidImportance.DEFAULT,
  });
  await Notifications.cancelAllScheduledNotificationsAsync();
  await Notifications.scheduleNotificationAsync({
    content: { title: 'JukeBox', body: tr('Ta sélection de la semaine est prête.', 'Your picks for the week are ready.') },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
      weekday: 2,
      hour: 8,
      minute: 0,
      channelId: 'lundi',
    },
  });
  await setMeta('notif_v2', 'ok');
}
