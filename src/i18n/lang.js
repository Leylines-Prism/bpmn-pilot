// Langue de l'interface : anglais par défaut, français au choix (bouton EN/FR de la barre).
// Le choix est retenu par le navigateur. Changer de langue recharge la page : le
// diagramme est gardé par la sauvegarde automatique.

const KEY = 'bpmn-editor-lang'
export const LANGS = ['en', 'fr']

function read() {
  try {
    const value = localStorage.getItem(KEY)
    if (LANGS.includes(value)) return value
  } catch {}
  return 'en'
}

// Modifiable seulement le temps d'un document (withLang) : l'interface garde sa langue.
export let lang = read()

// Texte dans la langue de l'interface : T('Open', 'Ouvrir').
export const T = (en, fr) => (lang === 'fr' ? fr : en)

// Nombre formaté selon la langue.
export const num = (n) => n.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US')

export function setLang(value) {
  try { localStorage.setItem(KEY, value) } catch {}
}

// Rédige un document dans une autre langue que celle de l'interface (onglet invisible du mode
// sans navigateur, ou langue demandée par l'agent), puis revient à la langue de l'interface.
export async function withLang(value, fn) {
  if (!LANGS.includes(value) || value === lang) return fn()
  const previous = lang
  lang = value
  try {
    return await fn()
  } finally {
    lang = previous
  }
}

// Langue probable d'une suite de libellés : 'fr', 'en', ou null si rien ne permet de trancher.
const FR = /[éèêàùçôîœ]|\b(le|la|les|des|du|de|et|un|une|au|aux|à|est|sans|pour|par|avec|demande|validée?|refusée?)\b/gi
const EN = /\b(the|and|of|to|is|for|with|without|request|approved|rejected|check|send|review)\b/gi
export function detectLang(texts) {
  const text = texts.filter(Boolean).join(' ')
  const fr = (text.match(FR) || []).length
  const en = (text.match(EN) || []).length
  if (fr === en) return null
  return fr > en ? 'fr' : 'en'
}
