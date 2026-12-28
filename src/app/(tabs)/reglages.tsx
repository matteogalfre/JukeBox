// Réglages : accès, fonctionnement, moteur de téléchargement.
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Telechargeur from '../../../modules/telechargeur';
import Acces, { useAccess } from '../../components/Acces';
import { Button, Chip, PageTitle, SectionHeader, type IconName } from '../../components/ui';
import { db, getMeta, setMeta } from '../../lib/db';
import { pl, tr } from '../../lib/i18n';
import { validateToken } from '../../lib/listenbrainz';
import { cleanup, COUNT_CHOICES, demoMode, refresh, setWeeklyCount, weeklyCount } from '../../lib/semaine';
import { colors, fonts, radius, space, TAB_BAR_SPACE } from '../../theme';

export default function Reglages() {
  const insets = useSafeAreaInsets();
  const { state, check } = useAccess();
  const [engine, setEngine] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [counts, setCounts] = useState<{ listens: number; library: number } | null>(null);
  // Nombre de titres de la sélection : pris en compte à la prochaine sélection.
  const [count, setCount] = useState(20);
  useEffect(() => {
    weeklyCount().then(setCount).catch(() => undefined);
  }, []);
  const pickCount = (n: number) => {
    setCount(n);
    setWeeklyCount(n).catch(() => undefined);
  };

  useEffect(() => {
    Telechargeur?.engineVersion().then(setEngine).catch(() => setEngine(null));
    (async () => {
      await refresh().catch(() => undefined);
      const d = await db();
      const l = await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM listens');
      const b = await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM library');
      setCounts({ listens: l?.n ?? 0, library: b?.n ?? 0 });
    })();
  }, []);

  const update = async () => {
    if (!Telechargeur) return;
    setUpdating(true);
    try {
      const r = await Telechargeur.updateEngine();
      setEngine(r.version);
      Alert.alert('yt-dlp', r.status === 'DONE' ? tr(`Mis à jour en ${r.version}.`, `Updated to ${r.version}.`) : tr('Déjà à jour.', 'Already up to date.'));
    } catch (e) {
      Alert.alert('yt-dlp', tr(`La mise à jour a échoué : ${(e as Error).message}`, `Update failed: ${(e as Error).message}`));
    } finally {
      setUpdating(false);
    }
  };

  const tidy = async () => {
    const r = await cleanup();
    const spared = !r.paused ? '' : r.paused === 'access'
      ? tr(' Rien n’est supprimé tant que l’accès aux notifications est coupé.', ' Nothing gets deleted while notification access is off.')
      : tr(' Rien n’est supprimé : aucune écoute notée ces derniers jours.', ' Nothing gets deleted: no listens recorded these last few days.');
    Alert.alert(
      tr('Ménage', 'Clean-up'),
      tr(
        `${r.kept} ${pl(r.kept, 'titre rangé', 'titres rangés')}, ${r.deleted} ${pl(r.deleted, 'supprimé', 'supprimés')}.`,
        `${r.kept} ${pl(r.kept, 'track', 'tracks')} moved to your library, ${r.deleted} deleted.`,
      ) + spared,
    );
  };

  return (
    <View style={styles.screen}>
      <PageTitle title={tr('Réglages', 'Settings')} subtitle={demoMode ? tr('Démo : rien n’est suivi ni téléchargé', 'Demo: nothing is tracked or downloaded') : undefined} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: space.page, paddingBottom: TAB_BAR_SPACE + insets.bottom }} showsVerticalScrollIndicator={false}>
        {state && <Acces state={state} onChange={check} />}

        <SectionHeader title={tr('Fonctionnement', 'How it works')} />
        <View style={styles.group}>
          <Row icon="calendar" label={tr('Sélection', 'Picks')} value={tr('Lundi 8 h', 'Monday 8 am')} first />
          <View style={[styles.row, styles.sep]}>
            <Ionicons name="albums" size={18} color={colors.muted} />
            <Text style={styles.label}>{tr('Titres par sélection', 'Tracks per selection')}</Text>
            <View style={styles.chips}>
              {COUNT_CHOICES.map((n) => (
                <Chip key={n} label={String(n)} active={count === n} onPress={() => pickCount(n)} />
              ))}
            </View>
          </View>
          <Row icon="radio" label={tr('Lecteur suivi', 'Tracked player')} value="Samsung Music" />
          <Row icon="git-branch" label={tr('Mélange', 'Mix')} value={tr('70 % de nouveaux', '70% new')} />
          <Row icon="musical-note" label="Format" value={tr('mp3 320 kbit/s', 'mp3 320 kbps')} />
          <Row icon="wifi" label={tr('Téléchargement', 'Downloads')} value={tr('Wi-Fi seulement', 'Wi-Fi only')} />
          {/* Vrai nom du dossier sur le téléphone : il ne se traduit pas. */}
          <Row icon="folder" label={tr('Dossier', 'Folder')} value="Music/JukeBox/Découvertes" />
          {counts && <Row icon="pulse" label={tr('Écoutes enregistrées', 'Listens recorded')} value={String(counts.listens)} />}
          {counts && <Row icon="phone-portrait" label={tr('Titres sur le téléphone', 'Tracks on the phone')} value={String(counts.library)} />}
        </View>
        <Text style={styles.foot}>
          {tr(
            'Le lundi suivant, un titre écouté en entier deux fois est rangé dans Music/JukeBox. Écouté une fois, il reste une semaine de plus. Jamais écouté en entier, il est supprimé.',
            'The following Monday, a track played all the way through twice moves to Music/JukeBox. Played once, it stays one more week. Never played all the way through, it gets deleted.',
          )}
        </Text>

        <ListenBrainz />

        <SectionHeader title={tr('Téléchargement', 'Downloads')} />
        <View style={styles.group}>
          <Row icon="logo-youtube" label="yt-dlp" value={engine ?? '–'} first />
        </View>
        <Text style={styles.foot}>{tr('Si les téléchargements échouent, YouTube a sûrement changé quelque chose : mets à jour yt-dlp.', 'If downloads fail, YouTube has probably changed something: update yt-dlp.')}</Text>
        <View style={styles.actions}>
          <Button label={updating ? tr('Mise à jour…', 'Updating…') : tr('Mettre à jour', 'Update')} icon="refresh" compact onPress={update} disabled={updating || !Telechargeur} />
          <Button label={tr('Faire le ménage', 'Clean up')} icon="trash-outline" compact onPress={tidy} disabled={!Telechargeur} />
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * Compte ListenBrainz (facultatif) : tes écoutes complètes y partent, et sa « Weekly Exploration »
 * calculée pour toi entre dans ta sélection du lundi.
 */
function ListenBrainz() {
  const [user, setUser] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!demoMode) getMeta('lb_user').then(setUser).catch(() => undefined);
  }, []);

  const link = async () => {
    const t = token.trim();
    if (!t) return;
    setBusy(true);
    try {
      const name = await validateToken(t);
      if (!name) return Alert.alert('ListenBrainz', tr('Ce jeton n’est pas reconnu. Copie-le depuis ta page de réglages ListenBrainz.', 'This token isn’t valid. Copy it from your ListenBrainz settings page.'));
      await setMeta('lb_token', t);
      await setMeta('lb_user', name);
      await setMeta('lb_sent_id', '0');
      setUser(name);
      setToken('');
      refresh().catch(() => undefined);
    } catch (e) {
      Alert.alert('ListenBrainz', tr(`Impossible de vérifier le jeton : ${(e as Error).message}`, `Couldn’t check the token: ${(e as Error).message}`));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    const d = await db();
    await d.runAsync("DELETE FROM meta WHERE key IN ('lb_token', 'lb_user', 'lb_sent_id')");
    setUser(null);
  };

  return (
    <>
      <SectionHeader title="ListenBrainz" />
      <View style={styles.group}>
        {user ? <Row icon="person-circle" label={tr('Compte relié', 'Linked account')} value={user} first /> : null}
        {!user ? (
          <View style={[styles.row, { paddingVertical: 8 }]}>
            <Ionicons name="key" size={18} color={colors.muted} />
            <TextInput
              value={token}
              onChangeText={setToken}
              placeholder={tr('Jeton utilisateur', 'User token')}
              placeholderTextColor={colors.dim}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
            />
          </View>
        ) : null}
      </View>
      <Text style={styles.foot}>
        {tr(
          "Facultatif. Avec ton compte, JukeBox envoie tes écoutes complètes à ListenBrainz, qui calcule chaque semaine une « Weekly Exploration » faite pour toi : elle entre dans ta sélection du lundi. Ton historique d'écoute devient public sur ton profil ListenBrainz. Sans compte, les titres similaires viennent quand même de ListenBrainz, de façon anonyme.",
          'Optional. With your account, JukeBox sends your full listens to ListenBrainz, which builds a “Weekly Exploration” for you every week: it goes into your Monday picks. Your listening history becomes public on your ListenBrainz profile. Without an account, similar tracks still come from ListenBrainz, anonymously.',
        )}
      </Text>
      <View style={styles.actions}>
        {user ? (
          <Button label={tr('Délier', 'Unlink')} icon="unlink" compact onPress={unlink} />
        ) : (
          <>
            <Button label={busy ? tr('Vérification…', 'Checking…') : tr('Relier', 'Link')} icon="link" compact onPress={link} disabled={busy || !token.trim() || demoMode} />
            <Button label={tr('Mon jeton', 'My token')} icon="open-outline" compact onPress={() => Linking.openURL('https://listenbrainz.org/settings/')} />
          </>
        )}
      </View>
    </>
  );
}

function Row({ icon, label, value, first }: { icon: IconName; label: string; value: string; first?: boolean }) {
  return (
    <View style={[styles.row, !first && styles.sep]}>
      <Ionicons name={icon} size={18} color={colors.muted} />
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  group: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.stroke, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  sep: { borderTopWidth: 1, borderTopColor: colors.stroke },
  label: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.text },
  value: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, maxWidth: '55%', textAlign: 'right' },
  foot: { fontFamily: fonts.regular, fontSize: 13, color: colors.dim, lineHeight: 19, marginTop: 10 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  chips: { flexDirection: 'row', gap: 6 },
  input: { flex: 1, fontFamily: fonts.regular, fontSize: 14, color: colors.text, paddingVertical: 8 },
});
