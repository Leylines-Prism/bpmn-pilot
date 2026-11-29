// Textes que form-js 2.2.0 écrit en anglais sans passer par sa fonction de traduction :
//   - libellés par défaut d'un composant neuf, rangés dans le schéma (« Text field », « Value »…) ;
//   - quelques textes affichés en dur (bouton « Browse », « Expression is empty ») ;
//   - deux messages d'erreur de l'import d'un formulaire.
// Les fonctions de traduction sont pures (testées dans test/forms.test.mjs). localizeFormDom()
// touche le DOM et n'est appelée que dans la page.

const LABELS = {
  'Text field': 'Champ texte',
  'Text area': 'Zone de texte',
  'Number': 'Nombre',
  'File picker': 'Choix de fichier',
  'Checkbox': 'Case à cocher',
  'Checkbox group': 'Groupe de cases à cocher',
  'Radio group': 'Boutons radio',
  'Select': 'Liste déroulante',
  'Tag list': "Liste d'étiquettes",
  'Table': 'Tableau',
  'Document preview': 'Aperçu de document',
  'Group': 'Groupe',
  'Dynamic list': 'Liste dynamique',
  'Button': 'Bouton',
}
const COLUMNS = { ID: 'ID', Name: 'Nom', Date: 'Date' }

// Composant neuf posé depuis la palette : ses textes par défaut en français. Seuls les textes
// laissés par form-js sont remplacés, jamais une valeur déjà réglée.
export function frenchDefaults(field) {
  if (!field || typeof field !== 'object') return field
  if (typeof field.label === 'string' && LABELS[field.label]) field.label = LABELS[field.label]
  if (field.timeLabel === 'Time') field.timeLabel = 'Heure'
  if (field.type === 'text' && field.text === '# Text') field.text = '# Texte'
  if (Array.isArray(field.values)) {
    field.values = field.values.map((v) => (v && v.label === 'Value' && v.value === 'value' ? { ...v, label: 'Valeur' } : v))
  }
  if (field.type === 'table' && Array.isArray(field.columns)) {
    field.columns = field.columns.map((c) => (c && COLUMNS[c.label] ? { ...c, label: COLUMNS[c.label] } : c))
  }
  return field
}

// Branche frenchDefaults sur la fabrique de composants d'un éditeur form-js : seuls les
// composants neufs passent par là (l'import d'un formulaire appelle create(…, false)).
export function useFrenchDefaults(editor) {
  const factory = editor.get('fieldFactory')
  const create = factory.create.bind(factory)
  factory.create = (attrs, isNewField = true) => {
    const field = create(attrs, isNewField)
    return isNewField ? frenchDefaults(field) : field
  }
}

const TEXTS = [
  [/^Browse$/, 'Parcourir'],
  [/^Expression is empty$/, 'Expression vide'],
  [/^Expression for '(.*)'$/, 'Expression de « $1 »'],
]
export function frenchText(text) {
  for (const [re, fr] of TEXTS) if (re.test(text)) return text.replace(re, fr)
  return text
}

const ERRORS = [
  [/^form field of type <(.*)> not supported$/, 'le type de composant « $1 » n\'est pas pris en charge par form-js 2.2.0'],
  [/^form field with id <(.*)> already exists$/, 'deux composants portent l\'identifiant « $1 »'],
]
export function frenchError(message) {
  for (const [re, fr] of ERRORS) if (re.test(message)) return message.replace(re, fr)
  return message
}

// Traduit les textes en dur dans `root`, maintenant et à chaque nouveau rendu. Renvoie une
// fonction qui arrête l'observation.
export function localizeFormDom(root) {
  const fix = () => {
    for (const el of root.querySelectorAll('.fjs-filepicker-button, .fjs-form-field-placeholder')) {
      for (const node of el.childNodes) {
        if (node.nodeType !== 3) continue
        const next = frenchText(node.nodeValue)
        if (next !== node.nodeValue) node.nodeValue = next
      }
    }
  }
  fix()
  const observer = new MutationObserver(fix)
  observer.observe(root, { childList: true, subtree: true, characterData: true })
  return () => observer.disconnect()
}
