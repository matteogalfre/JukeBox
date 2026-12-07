// Traitement par vagues : les recherches réseau d'une vague partent ensemble (le débit par
// service est tenu par http.ts), puis les résultats sont examinés un par un, dans l'ordre de
// priorité. On garde ainsi le choix « du meilleur candidat d'abord » sans attendre chaque
// réponse avant de lancer la suivante.

/**
 * - `keep(item)` : à examiner ? (relu à chaque vague, il peut dépendre de ce qui est déjà pris) ;
 * - `prep(item)` : la partie réseau, lancée en parallèle pour toute la vague ;
 * - `use(item, prepared)` : l'examen, dans l'ordre ; renvoie true pour tout arrêter.
 * `limit` borne le nombre d'éléments préparés en tout.
 */
export async function inWaves<T, P>(
  items: T[],
  opts: {
    size?: number;
    limit?: number;
    keep?: (item: T) => boolean;
    prep: (item: T) => Promise<P | null>;
    use: (item: T, prepared: P) => boolean | void;
  },
): Promise<void> {
  const size = opts.size ?? 8;
  const limit = opts.limit ?? Infinity;
  let i = 0;
  let prepared = 0;
  while (i < items.length && prepared < limit) {
    const wave: T[] = [];
    while (i < items.length && wave.length < size && prepared + wave.length < limit) {
      const item = items[i++];
      if (!opts.keep || opts.keep(item)) wave.push(item);
    }
    if (!wave.length) continue;
    prepared += wave.length;
    const results = await Promise.all(wave.map((item) => opts.prep(item).catch(() => null)));
    for (const [j, item] of wave.entries()) {
      const r = results[j];
      if (r === null) continue;
      if (opts.keep && !opts.keep(item)) continue;
      if (opts.use(item, r)) return;
    }
  }
}
