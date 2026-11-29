// Version et canal du site, fixés au build (vite.config.js).
//   APP_VERSION : « v1.1.0 » sur une version, « v1.1.0-12-gabc1234 » entre deux.
//   SITE_CHANNEL : « dev » pour la page en ligne qui suit main (/dev/), vide sinon.
/* global __APP_VERSION__, __SITE_CHANNEL__ */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''
const SITE_CHANNEL = typeof __SITE_CHANNEL__ === 'string' ? __SITE_CHANNEL__ : ''
export const IS_DEV_SITE = SITE_CHANNEL === 'dev'

// La page stable en ligne propose la page de développement, et inversement. Chacune vit sur sa
// propre origine (la page dev ne doit pas pouvoir lire le stockage de la page stable) :
// VITE_OTHER_SITE_URL donne l'adresse complète de l'autre page. Sans elle, pas de lien.
// Rien dans l'image Docker ni en développement local.
function otherSite() {
  if (import.meta.env.MODE !== 'online') return ''
  try {
    const url = new URL((import.meta.env.VITE_OTHER_SITE_URL || '').trim())
    if (url.protocol === 'https:') return url.href.endsWith('/') ? url.href : url.href + '/'
  } catch {}
  return ''
}
export const OTHER_SITE = otherSite()
