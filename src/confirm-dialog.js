// Confirmation dans une fenêtre de l'application, à la place de confirm() du navigateur :
// même allure que les autres fenêtres, et elle s'affiche aussi là où confirm() est bloqué
// (navigateur intégré de certaines applications). Renvoie une promesse : true si la personne
// confirme, false si elle annule, ferme ou presse Échap.
import { T } from './i18n/lang.js'

let dialog = null

function build() {
  dialog = document.createElement('dialog')
  dialog.id = 'confirm-dialog'
  dialog.innerHTML = `
    <form method="dialog">
      <h2></h2>
      <p class="confirm-text"></p>
      <div class="actions">
        <span class="grow"></span>
        <button class="btn" type="submit" value="cancel"></button>
        <button class="btn primary" type="submit" value="ok"></button>
      </div>
    </form>`
  document.body.append(dialog)
  return dialog
}

// title : question courte ; message : ce qui va se passer ; confirm : libellé du bouton.
export function confirmDialog({ title, message = '', confirm = T('Confirm', 'Confirmer'), cancel = T('Cancel', 'Annuler'), danger = false } = {}) {
  const box = dialog || build()
  if (box.open) box.close('cancel')
  box.querySelector('h2').textContent = title
  const text = box.querySelector('.confirm-text')
  text.textContent = message
  text.hidden = !message
  const [no, yes] = box.querySelectorAll('.actions .btn')
  no.textContent = cancel
  yes.textContent = confirm
  yes.classList.toggle('danger', danger)
  box.returnValue = ''
  return new Promise((resolve) => {
    box.addEventListener('close', () => resolve(box.returnValue === 'ok'), { once: true })
    box.showModal()
    yes.focus()
  })
}
