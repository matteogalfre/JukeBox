// Décisions du lundi, sans base ni réseau (testées avec npm test) : que devient une découverte
// téléchargée, et quelles cartes non triées reviennent.
const DAY = 24 * 3600 * 1000;

/** Sans aucune écoute notée depuis ce délai, on ne se fie plus au suivi. */
const SILENCE = 3 * DAY;

/** Pourquoi le ménage ne supprime rien : accès retiré, ou aucune écoute notée ces derniers jours. */
export type Pause = 'access' | 'silent';

export function pauseReason(hasAccess: boolean, lastListenAt: number | null, now = Date.now()): Pause | null {
  if (!hasAccess) return 'access';
  return lastListenAt === null || now - lastListenAt > SILENCE ? 'silent' : null;
}

/**
 * - écoutée en entier 2 fois : rangée ; 1 fois : une semaine de plus, puis rangée ;
 * - jamais écoutée en entier : supprimée, mais seulement après 6 jours où le suivi marchait.
 *   `gapAt` est la dernière fois où il ne marchait pas : le délai repart de là.
 */
export function fate(
  d: { downloadedAt: number; fullListens: number; pause: Pause | null; gapAt: number },
  now = Date.now(),
): 'library' | 'delete' | 'wait' {
  if (d.fullListens >= 2) return 'library';
  if (d.fullListens === 1) return now - d.downloadedAt >= 13 * DAY ? 'library' : 'wait';
  if (d.pause) return 'wait';
  return now - Math.max(d.downloadedAt, d.gapAt) >= 6 * DAY ? 'delete' : 'wait';
}

/**
 * Cartes non triées à remettre en tête : les plus récentes d'abord, la moitié de la sélection au
 * plus pour qu'il y ait toujours du neuf. Les autres attendent la fois suivante.
 */
export function carryOver<T extends { created_at: number; position: number }>(rows: T[], total: number): T[] {
  return [...rows]
    .sort((a, b) => b.created_at - a.created_at || a.position - b.position)
    .slice(0, Math.floor(total / 2));
}
