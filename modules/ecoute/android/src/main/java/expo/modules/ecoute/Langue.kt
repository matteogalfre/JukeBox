package expo.modules.ecoute

import java.util.Locale

/**
 * Textes renvoyés à l'interface : français si le téléphone (ou le réglage de langue de l'app)
 * est en français, anglais sinon. Même règle que src/lib/i18n.ts.
 */
internal fun tr(fr: String, en: String): String = if (Locale.getDefault().language == "fr") fr else en
