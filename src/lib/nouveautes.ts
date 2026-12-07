// Nouveautés : ce que tes artistes (écoutés ou gardés au tri) viennent de sortir. Le reste du
// moteur ne propose que les titres phares d'un artiste, jamais ses sorties récentes.
import * as dz from './deezer';
import { DAY, isRecent } from './gout';
import { locale, tr } from './i18n';
import { isLive, trackKey } from './norm';
import { allowed, cached, resolve, toProposal, type Proposal, type RecoInput, type Seed } from './reco';
import { inWaves } from './vagues';

type Ctx = Omit<RecoInput, 'seeds' | 'count' | 'knownShare' | 'seedTracks'>;

/**
 * Un titre par artiste, pris dans sa sortie la plus récente (moins de 45 jours) : le plus
 * écouté de l'album, ou le single lui-même.
 */
export async function newReleases(ctx: Ctx, artists: Seed[], count: number): Promise<Proposal[]> {
  if (count <= 0 || !artists.length) return [];
  const out: Proposal[] = [];
  const taken = new Set<string>();
  const sorted = [...artists].sort((a, b) => b.weight - a.weight);
  // Par petites vagues : on s'arrête dès qu'on a assez de sorties récentes.
  await inWaves(sorted, {
    size: 6,
    limit: 18,
    keep: () => out.length < count,
    prep: async (a) => {
      const info = await resolve(ctx, a.name);
      if (!info.deezerId) return null;
      const albums = await cached(ctx, `albums:${info.deezerId}`, 2 * DAY, () => dz.artistAlbums(info.deezerId!));
      const fresh = albums
        .filter((al) => isRecent(al.release_date, 45) && !isLive(al.title))
        .sort((x, y) => y.release_date.localeCompare(x.release_date))[0];
      if (!fresh) return null;
      const tracks = await cached(ctx, `albumtracks:${fresh.id}`, 30 * DAY, () => dz.albumTracks(fresh.id));
      return { info, album: fresh, tracks };
    },
    use: (a, { info, album, tracks }) => {
      // Les titres d'un album arrivent sans l'album : on le rattache pour la pochette.
      const withAlbum = tracks
        .filter((t) => t.artist?.id === info.deezerId)
        .map((t) => ({ ...t, album: { id: album.id, title: album.title, cover_medium: album.cover_medium, cover_xl: album.cover_xl } }))
        .sort((x, y) => (y.rank ?? 0) - (x.rank ?? 0));
      for (const t of withAlbum) {
        const ok = allowed(ctx, t, taken);
        if (!ok) continue;
        const when = new Date(album.release_date).toLocaleDateString(locale, { day: 'numeric', month: 'long' });
        const kind = ctx.ownedArtists.has(info.key) ? 'known' : 'new';
        out.push(toProposal(t, ok.id, ok.key, info.genre, tr(`Sorti le ${when}`, `Out on ${when}`), kind, 'new_releases'));
        taken.add(trackKey(t.artist.name, t.title));
        break;
      }
      return out.length >= count;
    },
  });
  return out;
}
