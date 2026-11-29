// Fenêtre « Validation Camunda », ouverte après un export Camunda 8 ou 7 qui laisse
// quelque chose à voir : éléments non pris en charge, réglages à compléter dans Camunda
// Modeler, avertissements. Les messages sont ceux des règles de Camunda, en anglais.

import { T } from './i18n/lang.js'
import { addDialogClose } from './dialog-close.js'

let dialog = null

function build() {
  dialog = document.createElement('dialog')
  dialog.id = 'camunda-check-dialog'
  dialog.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p class="hint camunda-check-intro"></p>
      <div class="camunda-check-groups"></div>
      <div class="actions"><span class="grow"></span><button type="submit" class="btn primary">${T('OK', 'OK')}</button></div>
    </form>`
  addDialogClose(dialog, { help: ['help.html#camunda-check', 'aide.html#validation-camunda'] })
  document.body.appendChild(dialog)
}

function group(title, hint, items, kind) {
  const section = document.createElement('section')
  section.className = `camunda-check-group ${kind}`
  const h = document.createElement('h3')
  h.textContent = `${title} (${items.total})`
  const p = document.createElement('p')
  p.className = 'hint'
  p.textContent = hint
  const list = document.createElement('ul')
  for (const item of items.list) {
    const li = document.createElement('li')
    const who = document.createElement('strong')
    who.textContent = item.name ? `${item.name} (${item.id})` : item.id || T('Diagram', 'Diagramme')
    li.append(who, document.createTextNode(` : ${item.message}`))
    list.append(li)
  }
  if (items.total > items.list.length) {
    const li = document.createElement('li')
    li.textContent = T(`and ${items.total - items.list.length} more`, `et ${items.total - items.list.length} de plus`)
    list.append(li)
  }
  section.append(h, p, list)
  return section
}

// Ligne courte pour la barre d'état, après l'export.
export function camundaCheckLine(v) {
  if (!v || v.error) return T('Camunda check unavailable', 'validation Camunda indisponible')
  if (!v.ok) return T(`${v.counts.unsupported} element(s) not supported by Camunda ${v.version}`, `${v.counts.unsupported} élément(s) non pris en charge par Camunda ${v.version}`)
  if (v.counts.todo) return T(`valid for Camunda ${v.version}, ${v.counts.todo} setting(s) to complete in Camunda Modeler`, `valide pour Camunda ${v.version}, ${v.counts.todo} réglage(s) à compléter dans Camunda Modeler`)
  return T(`validated for Camunda ${v.version}`, `validé pour Camunda ${v.version}`)
}

// v : résultat de checkCamunda (src/camunda-check.js). Rien à montrer : la fenêtre ne s'ouvre pas.
export function showCamundaCheck(v) {
  if (!v || v.error || (!v.counts.unsupported && !v.counts.todo && !v.counts.notes)) return false
  if (!dialog) build()
  dialog.querySelector('.dlg-head h2, h2').textContent = T(`Camunda ${v.version} check`, `Validation Camunda ${v.version}`)
  dialog.querySelector('.camunda-check-intro').textContent = !v.ok
    ? T('The file is exported, but Camunda will refuse it until these elements change in the diagram.', 'Le fichier est exporté, mais Camunda le refusera tant que ces éléments n\'auront pas changé dans le diagramme.')
    : T('The file is valid for this version of Camunda. The technical settings below are completed in Camunda Modeler before deploying, as for any documentation model.', 'Le fichier est valide pour cette version de Camunda. Les réglages techniques ci-dessous se complètent dans Camunda Modeler avant le déploiement, comme pour tout modèle de documentation.')
  const groups = dialog.querySelector('.camunda-check-groups')
  groups.replaceChildren()
  const pack = (key) => ({ list: v[key], total: v.counts[key] })
  if (v.counts.unsupported) groups.append(group(T('Not supported', 'Non pris en charge'), T('To change in the diagram: Camunda does not run these elements or settings.', 'À changer dans le diagramme : Camunda n\'exécute pas ces éléments ou réglages.'), pack('unsupported'), 'unsupported'))
  if (v.counts.todo) groups.append(group(T('To complete in Camunda Modeler', 'À compléter dans Camunda Modeler'), T('Engine settings a documentation model does not carry: job type, message, called process…', 'Réglages du moteur qu\'un modèle de documentation ne porte pas : type de travail, message, processus appelé…'), pack('todo'), 'todo'))
  if (v.counts.notes) groups.append(group(T('Warnings', 'Avertissements'), T('They do not prevent the deployment.', 'Ils n\'empêchent pas le déploiement.'), pack('notes'), 'notes'))
  dialog.showModal()
  return true
}
