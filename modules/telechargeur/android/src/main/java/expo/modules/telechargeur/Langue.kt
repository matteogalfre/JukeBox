package expo.modules.telechargeur

import java.util.Locale

/**
 * Textes renvoyés à l'interface (erreurs de téléchargement) : français si le téléphone (ou le
 * réglage de langue de l'app) est en français, anglais sinon. Même règle que src/lib/i18n.ts.
 */
internal fun tr(fr: String, en: String): String = if (Locale.getDefault().language == "fr") fr else en
