import { getLocales } from 'expo-localization';

// Langue de l'interface : français si le téléphone (ou le réglage de langue de l'app) est en
// français, anglais sinon. Lue une fois au lancement.
export const langue: 'fr' | 'en' = getLocales()[0]?.languageCode === 'fr' ? 'fr' : 'en';
export const enFrancais = langue === 'fr';

/** Locale pour les dates, nombres et tris. */
export const locale = enFrancais ? 'fr-FR' : 'en-GB';

/** Texte de l'interface : `tr('Texte français', 'English text')`. */
export const tr = (fr: string, en: string) => (enFrancais ? fr : en);

/** Accord du pluriel : `pl(n, 'page', 'pages')`, à passer dans `tr` pour chaque langue. */
export const pl = (n: number, un: string, plusieurs: string) => (n > 1 || (n === 0 && !enFrancais) ? plusieurs : un);
