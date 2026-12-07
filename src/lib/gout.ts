// Ce que ton tri et tes écoutes disent de tes goûts. Fonctions pures, testées depuis le Mac
// (npm test).

export const DAY = 24 * 3600 * 1000;

/** Poids d'un événement selon son âge : 1 aujourd'hui, 0,5 au bout de `halfLifeDays`. */
export function decay(at: number, halfLifeDays: number, now = Date.now()): number {
  return Math.pow(0.5, Math.max(0, now - at) / (halfLifeDays * DAY));
}

/** Ce qu'on sait d'un titre proposé une fois trié. */
export type Verdict = {
  decision: string;
  /** Secondes d'extrait écoutées avant de trier (null avant la 0.2). */
  heardS: number | null;
  youtube: boolean;
  /** Le lundi suivant : rangé dans ta bibliothèque, ou supprimé faute d'écoute. */
  outcome: string | null;
  /** Écoutes complètes dans Samsung Music après le tri. */
  fullListens: number;
};

/**
 * Note d'un titre proposé : positive si tu l'aimes, négative sinon.
 * - garder ou « j'ai déjà » : +1 ; passer : de -1,5 (au bout de 3 s) à -0,5 (extrait écouté presque en entier) ;
 * - ouvert sur YouTube : +0,5 (ça t'a intrigué) ;
 * - chaque écoute complète ensuite : +0,5 (jusqu'à 3) ;
 * - rangé dans ta bibliothèque : +1,5 ; supprimé sans avoir été écouté : -0,5.
 */
export function verdictScore(v: Verdict): number {
  let s: number;
  if (v.decision === 'reject') s = v.heardS == null ? -1 : v.heardS < 6 ? -1.5 : v.heardS < 20 ? -1 : -0.5;
  else s = 1;
  if (v.youtube) s += 0.5;
  s += 0.5 * Math.min(v.fullListens, 3);
  if (v.outcome === 'library') s += 1.5;
  else if (v.outcome === 'deleted') s -= 0.5;
  return s;
}

/** Valeur d'une écoute Samsung Music selon qu'elle est complète, partielle ou passée. */
export function listenValue(kind: string): number {
  return kind === 'listen' ? 1 : kind === 'partial' ? 0.4 : -0.3;
}

/** Facteur de genre : 1 = neutre, jusqu'à 0,2 si tu le passes souvent, 1,8 si tu le gardes. */
export function genreFactor(keep: number, reject: number): number {
  const f = (2 * (keep + 1)) / (keep + reject + 2);
  return Math.min(1.8, Math.max(0.2, f));
}

/** Un artiste nettement plus passé que gardé n'est plus proposé comme « nouveau ». */
export function isBlocked(keep: number, reject: number): boolean {
  return reject - keep >= 2;
}

/**
 * Tirage pondéré sans remise : les plus gros poids sortent le plus souvent, sans que ce soient
 * toujours les mêmes d'une semaine à l'autre.
 */
export function weightedSample<T>(items: T[], weight: (t: T) => number, n: number, rand: () => number = Math.random): T[] {
  return items
    .map((t) => ({ t, k: Math.pow(rand(), 1 / Math.max(weight(t), 1e-6)) }))
    .sort((a, b) => b.k - a.k)
    .slice(0, n)
    .map((x) => x.t);
}

/** Les `keep` premiers restent, le reste est tiré au sort parmi les `pool` suivants. */
export function rotate<T>(sorted: T[], weight: (t: T) => number, keep: number, n: number, pool: number, rand: () => number = Math.random): T[] {
  const head = sorted.slice(0, Math.min(keep, n));
  const tail = weightedSample(sorted.slice(head.length, head.length + pool), weight, n - head.length, rand);
  return [...head, ...tail];
}

// --- Parts de chaque source, ajustées à ce que tu gardes ---

/** D'où vient une proposition. */
export type Source = 'known' | 'artists' | 'tracks' | 'exploration' | 'new_releases' | 'adventure';

export type SourceStat = {
  source: Source;
  /** Part de départ (n'importe quelle échelle). */
  base: number;
  /** Titres de cette source triés ces derniers mois, et parmi eux ceux que tu as aimés. */
  shown: number;
  kept: number;
  /** Faux si la source ne peut rien donner (Weekly Exploration sans compte, par exemple). */
  available: boolean;
};

/**
 * Répartit `total` places entre les sources. Chaque source part de sa part de base ; son taux
 * de garde la fait monter ou descendre (entre la moitié et le double). Pour ne pas sur-réagir à
 * trois titres, ce taux part du taux moyen comme s'il y avait déjà 4 titres triés. Chaque source
 * disponible garde au moins une place quand il y en a assez, pour continuer à la tester.
 */
export function allocate(total: number, stats: SourceStat[]): Map<Source, number> {
  const out = new Map<Source, number>();
  const avail = stats.filter((s) => s.available && s.base > 0);
  if (total <= 0 || !avail.length) return out;
  const shown = avail.reduce((a, s) => a + s.shown, 0);
  const kept = avail.reduce((a, s) => a + s.kept, 0);
  const global = (kept + 1) / (shown + 2);
  const weights = avail.map((s) => {
    const rate = (s.kept + 4 * global) / (s.shown + 4);
    return { s: s.source, w: s.base * Math.min(2, Math.max(0.5, rate / global)) };
  });
  const floor = total >= avail.length ? 1 : 0;
  for (const { s } of weights) out.set(s, floor);
  const left = total - floor * weights.length;
  const sum = weights.reduce((a, x) => a + x.w, 0);
  const exact = weights.map((x) => ({ s: x.s, e: (x.w / sum) * left }));
  let rest = left;
  for (const x of exact) {
    const n = Math.floor(x.e);
    out.set(x.s, (out.get(x.s) ?? 0) + n);
    rest -= n;
  }
  // Plus forts restes, puis plus forts poids en cas d'égalité.
  exact.sort((a, b) => b.e % 1 - (a.e % 1) || b.e - a.e);
  for (const x of exact) {
    if (rest <= 0) break;
    out.set(x.s, (out.get(x.s) ?? 0) + 1);
    rest -= 1;
  }
  return out;
}

/** Une proposition triée compte comme « aimée » quand sa note (verdictScore) est positive. */
export function liked(score: number): boolean {
  return score > 0;
}

/** Sortie dans les `days` derniers jours, et pas une date à venir (Deezer annonce des albums futurs). */
export function isRecent(releaseDate: string, days: number, now = Date.now()): boolean {
  const t = Date.parse(releaseDate);
  return Number.isFinite(t) && t <= now && now - t <= days * DAY;
}
