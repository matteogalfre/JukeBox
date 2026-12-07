// Requêtes JSON avec un débit limité par service (MusicBrainz : 1 requête par seconde ;
// Deezer : 50 requêtes / 5 s).
//
// Les requêtes partent à intervalles réguliers sans attendre la réponse de la précédente :
// c'est le temps d'aller-retour réseau, pas la limite des services, qui ralentissait tout quand
// elles partaient une par une. Un plafond de requêtes simultanées par service évite de les
// noyer, et une même adresse demandée deux fois en même temps n'est envoyée qu'une fois.

type Queue = { gapMs: number; next: number; active: number; max: number; waiting: (() => void)[] };

const queues: Record<string, Queue> = {};
const inflight = new Map<string, Promise<unknown>>();

/** Requêtes simultanées permises par service (6 par défaut). */
const MAX_IN_FLIGHT: Record<string, number> = { musicbrainz: 2, 'listenbrainz-api': 2 };

function queue(name: string, gapMs: number): Queue {
  if (!queues[name]) queues[name] = { gapMs, next: 0, active: 0, max: MAX_IN_FLIGHT[name] ?? 6, waiting: [] };
  return queues[name];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Attend une place libre puis le prochain créneau de départ du service. */
async function slot(q: Queue) {
  if (q.active >= q.max) await new Promise<void>((r) => q.waiting.push(r));
  q.active += 1;
  const now = Date.now();
  const start = Math.max(now, q.next);
  q.next = start + q.gapMs;
  if (start > now) await sleep(start - now);
}

function release(q: Queue) {
  q.active -= 1;
  q.waiting.shift()?.();
}

export async function getJson<T>(
  url: string,
  opts: { service: string; gapMs: number; headers?: Record<string, string>; retries?: number; body?: string },
): Promise<T> {
  const shared = !opts.body ? inflight.get(url) : undefined;
  if (shared) return shared as Promise<T>;
  const q = queue(opts.service, opts.gapMs);
  const run = async (): Promise<T> => {
    let attempt = 0;
    for (;;) {
      await slot(q);
      try {
        const res = await fetch(url, { method: opts.body ? 'POST' : 'GET', headers: opts.headers, body: opts.body });
        if (res.status === 429 || res.status === 503) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { fatal: true });
        return (await res.json()) as T;
      } catch (e) {
        attempt += 1;
        if ((e as { fatal?: boolean }).fatal || attempt > (opts.retries ?? 2)) throw e;
        // Service saturé : on décale aussi les requêtes suivantes.
        q.next = Math.max(q.next, Date.now() + 1000 * attempt * attempt);
      } finally {
        release(q);
      }
    }
  };
  const p = run();
  if (!opts.body) {
    inflight.set(url, p);
    p.finally(() => inflight.delete(url)).catch(() => undefined);
  }
  return p;
}
