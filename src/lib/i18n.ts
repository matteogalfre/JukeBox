// Langue de l'interface : français si le téléphone (ou le réglage de langue de l'app) est en
// français, anglais sinon. Lue une fois au lancement.
// expo-localization n'existe que dans l'appli : hors de l'appli (essais du moteur sur Mac), on
// prend la langue du système.
function codeLangue(): string | undefined {
  try {
    return (require('expo-localization') as typeof import('expo-localization')).getLocales()[0]?.languageCode ?? undefined;
  } catch {
    return Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2);
  }
}
export const langue: 'fr' | 'en' = codeLangue() === 'fr' ? 'fr' : 'en';
export const enFrancais = langue === 'fr';

/** Locale pour les dates, nombres et tris. */
export const locale = enFrancais ? 'fr-FR' : 'en-GB';

/** Texte de l'interface : `tr('Texte français', 'English text')`. */
export const tr = (fr: string, en: string) => (enFrancais ? fr : en);

/** Accord du pluriel : `pl(n, 'page', 'pages')`, à passer dans `tr` pour chaque langue. */
export const pl = (n: number, un: string, plusieurs: string) => (n > 1 || (n === 0 && !enFrancais) ? plusieurs : un);
