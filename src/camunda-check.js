// Validation d'un fichier exporté pour Camunda (Exporter > BPMN pour Camunda, et
// validate_diagram avec target) par les règles que Camunda publie lui-même
// (bpmnlint-plugin-camunda-compat), pour la version visée : Camunda 8.10 ou 7.24.
//
// Les remarques sont rangées en trois groupes :
//   unsupported  élément ou réglage que cette version refuse : c'est au diagramme de changer ;
//   todo         réglage technique à compléter dans Camunda Modeler avant le déploiement
//                (type de travail d'une tâche de service, message d'un événement…) : normal
//                pour un modèle de documentation ;
//   notes        avertissements des mêmes règles, qui n'empêchent pas le déploiement.
// Camunda 7 : le jeu de règles publié pour la 7.24 ne vérifie que la durée de conservation
// de l'historique, que l'export écrit toujours. La validation y est donc légère.
//
// checkCamunda() ne charge rien : l'appelant donne le moddle (avec l'extension zeebe ou
// camunda), la configuration empaquetée et le Linter. checkCamundaInPage() les charge à la
// demande dans la page (npm run lint:pack produit src/packed-camunda8-lint.js et
// src/packed-camunda7-lint.js).

export const CAMUNDA_VERSIONS = { 8: '8.10', 7: '7.24' }

// Types d'erreur de camunda-compat (rules/utils/error-types.js) qui demandent un réglage absent.
const REQUIRED = /Required$/

const MAX_ITEMS = 30

export function classifyCamunda(results, names = new Map()) {
  const unsupported = []
  const todo = []
  const notes = []
  for (const [rule, reports] of Object.entries(results || {})) {
    for (const report of reports) {
      const item = {
        ...(report.id ? { id: report.id } : {}),
        ...(names.get(report.id) ? { name: names.get(report.id) } : {}),
        rule: rule.replace(/^camunda-compat\//, ''),
        message: String(report.message || ''),
      }
      const type = report.data?.type || ''
      if (report.category === 'warn' || report.category === 'info') notes.push(item)
      else if (REQUIRED.test(type)) todo.push(item)
      else unsupported.push(item)
    }
  }
  const cap = (list) => list.slice(0, MAX_ITEMS)
  return {
    ok: unsupported.length === 0,
    ready: unsupported.length === 0 && todo.length === 0,
    unsupported: cap(unsupported),
    todo: cap(todo),
    notes: cap(notes),
    counts: { unsupported: unsupported.length, todo: todo.length, notes: notes.length },
  }
}

// xml : le fichier préparé par toCamunda (src/export-camunda.js). target : 8 ou 7.
export async function checkCamunda(xml, target, { moddle, packed, Linter }) {
  const { rootElement: definitions } = await moddle.fromXML(xml, 'bpmn:Definitions')
  const results = await new Linter({ config: packed.config, resolver: packed.resolver }).lint(definitions)
  const names = new Map()
  const visit = (el) => {
    if (!el || typeof el !== 'object') return
    if (el.id && el.name) names.set(el.id, el.name)
    for (const key of ['rootElements', 'flowElements', 'participants', 'artifacts']) for (const child of el[key] || []) visit(child)
  }
  visit(definitions)
  return { target, version: CAMUNDA_VERSIONS[target], ...classifyCamunda(results, names) }
}

export async function checkCamundaInPage(xml, target) {
  const [{ BpmnModdle }, { Linter }, packed, ext] = await Promise.all([
    import('bpmn-moddle'),
    import('bpmnlint'),
    target === 8 ? import('./packed-camunda8-lint.js') : import('./packed-camunda7-lint.js'),
    target === 8 ? import('zeebe-bpmn-moddle/resources/zeebe.json') : import('camunda-bpmn-moddle/resources/camunda.json'),
  ])
  const moddle = BpmnModdle({ [target === 8 ? 'zeebe' : 'camunda']: ext.default || ext })
  return checkCamunda(xml, target, { moddle, packed, Linter })
}
