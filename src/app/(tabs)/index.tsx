// La sélection de la semaine.
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Acces, { useAccess } from '../../components/Acces';
import BatchView from '../../components/BatchView';
import { Empty, PrimaryButton, Wordmark } from '../../components/ui';
import { locale, tr } from '../../lib/i18n';
import { demoMode, ensureWeek, refresh, regenerate, weeklyCount } from '../../lib/semaine';
import { colors, fonts, space, TAB_BAR_SPACE } from '../../theme';

function weekLabel(batch: string) {
  const d = new Date(`${batch.slice(0, 10)}T12:00:00`);
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'long' });
}

export default function Semaine() {
  const insets = useSafeAreaInsets();
  const { state: access, check } = useAccess();
  const [week, setWeek] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState(20);
  useEffect(() => {
    weeklyCount().then(setCount).catch(() => undefined);
  }, []);
  const ready = !!access && access.music;

  const prepare = useCallback(async () => {
    setError(null);
    setProgress(tr('Préparation de la sélection', 'Getting your picks ready'));
    try {
      setWeek(await ensureWeek(setProgress));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  }, []);

  const again = useCallback(async () => {
    setError(null);
    setProgress(tr('Nouvelle sélection', 'New picks'));
    try {
      setWeek(await regenerate(setProgress));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!ready) return;
      refresh().catch(() => undefined);
      if (!week) prepare();
    }, [ready, week, prepare]),
  );

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: TAB_BAR_SPACE + insets.bottom, paddingHorizontal: space.page }}
        showsVerticalScrollIndicator={false}
      >
        <Wordmark />

        {access && !ready ? (
          <>
            <Text style={styles.h1}>{tr('Ta sélection du lundi', 'Your Monday picks')}</Text>
            <Text style={styles.lead}>
              {tr(
                `Chaque lundi, ${count} titres choisis d'après ce que tu écoutes dans Samsung Music. Tu écoutes les extraits, tu gardes ce qui te plaît, et les titres arrivent dans ta musique.`,
                `Every Monday, ${count} tracks picked from what you play in Samsung Music. Listen to the previews, keep what you like, and the tracks land in your music.`,
              )}
            </Text>
            <Acces state={access} onChange={check} />
          </>
        ) : (
          <>
            <Text style={styles.h1}>{tr('Cette semaine', 'This week')}</Text>
            <Text style={styles.lead}>{week ? (week.includes('+') ? tr(`Nouvelle sélection, semaine du ${weekLabel(week)}`, `New picks, week of ${weekLabel(week)}`) : tr(`Sélection du ${weekLabel(week)}`, `Picks for ${weekLabel(week)}`)) : demoMode ? tr('Démo', 'Demo') : ' '}</Text>
            {progress ? (
              <View style={styles.loading}>
                <ActivityIndicator color={colors.accent} />
                <Text style={styles.loadingText}>{progress}</Text>
                <Text style={styles.loadingHint}>{tr('Environ une minute la première fois', 'About a minute the first time')}</Text>
              </View>
            ) : error ? (
              <Empty icon="cloud-offline-outline" title={tr('Sélection indisponible', 'Picks unavailable')} text={error} action={<PrimaryButton label={tr('Réessayer', 'Try again')} compact onPress={prepare} style={{ marginTop: 12 }} />} />
            ) : week ? (
              <BatchView key={week} batch={week} onAgain={again} />
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  h1: { fontFamily: fonts.displayHeavy, fontSize: 36, color: colors.text, letterSpacing: -1, marginTop: 22 },
  lead: { fontFamily: fonts.medium, fontSize: 14, color: colors.muted, marginTop: 2, marginBottom: 18, lineHeight: 20 },
  loading: { alignItems: 'center', gap: 10, paddingVertical: 80 },
  loadingText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  loadingHint: { fontFamily: fonts.regular, fontSize: 13, color: colors.dim },
});
