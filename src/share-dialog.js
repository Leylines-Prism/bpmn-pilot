// Exporter > Lien… : la fenêtre qui fabrique le lien de partage, et l'ouverture d'un lien
// reçu (au chargement de la page, ou collé dans la barre d'adresse d'un onglet déjà ouvert).
// Le format du lien est décrit dans src/share-link.js.

import { T, num } from './i18n/lang.js'
import { addDialogClose } from './dialog-close.js'
import { PASSWORD_MIN_LENGTH } from './password-key.js'
import { decodeShare, encodeShare, isLocked, LONG_LINK_LENGTH, MAX_LINK_LENGTH, shareFragment, shareSupported, shareUrl } from './share-link.js'

const HELP = ['help.html#share-link', 'aide.html#lien-de-partage']

// Tranche de taille envoyée à la mesure d'audience, jamais le contenu.
const sizeBand = (n) => (n <= 2000 ? '2k' : n <= 8000 ? '8k' : n <= 16000 ? '16k' : '32k')

export function setupShareDialog({ button, getXml, getName, isEmpty, track }) {
  if (!shareSupported()) {
    button.hidden = true
    return
  }
  button.addEventListener('click', async () => {
    if (isEmpty()) {
      alert(T('The diagram is empty: nothing to share.', 'Le diagramme est vide : rien à partager.'))
      return
    }
    open(await getXml(), getName())
  })

  function open(xml, name) {
    const dialog = document.createElement('dialog')
    dialog.id = 'share-dialog'
    dialog.innerHTML = `
      <form method="dialog">
        <h2>${T('Share link', 'Lien de partage')}</h2>
        <p class="hint">${T(
          'The diagram travels inside the link, compressed: it is never sent to the server. Whoever has the link opens the diagram with all its information, unless you set a password.',
          'Le diagramme voyage dans le lien, compressé : il n\'est jamais envoyé au serveur. Qui a le lien ouvre le diagramme avec toutes ses informations, sauf si vous ajoutez un mot de passe.')}</p>
        <label class="share-check"><input type="checkbox" id="share-readonly"> ${T('Read-only: opens in presentation mode, Esc to edit', 'Lecture seule : s\'ouvre en présentation, Échap pour modifier')}</label>
        <label class="share-check"><input type="checkbox" id="share-lock"> ${T('Protect with a password', 'Protéger par un mot de passe')}</label>
        <div class="share-password" hidden>
          <label>${T('Password', 'Mot de passe')}<input type="password" id="share-pw-1" autocomplete="new-password" minlength="${PASSWORD_MIN_LENGTH}"></label>
          <label>${T('Confirm the password', 'Confirmer le mot de passe')}<input type="password" id="share-pw-2" autocomplete="new-password"></label>
          <p class="hint">${T(
            `AES-256 encryption in your browser, at least ${PASSWORD_MIN_LENGTH} characters. Send the password by another channel than the link.`,
            `Chiffrement AES-256 dans votre navigateur, ${PASSWORD_MIN_LENGTH} caractères minimum. Envoyez le mot de passe par un autre canal que le lien.`)}</p>
          <div class="actions"><span class="grow"></span><button type="button" class="btn" id="share-encrypt" data-icon="lock">${T('Encrypt the link', 'Chiffrer le lien')}</button></div>
        </div>
        <label>${T('Link', 'Lien')}<textarea id="share-url" rows="4" readonly spellcheck="false"></textarea></label>
        <p class="share-size" aria-live="polite"></p>
        <p class="error" role="alert"></p>
        <div class="actions"><span class="grow"></span>
          <button type="button" class="btn" id="share-native" data-icon="share" hidden>${T('Share…', 'Partager…')}</button>
          <button type="submit" class="btn primary" id="share-copy" data-icon="share">${T('Copy the link', 'Copier le lien')}</button>
        </div>
      </form>`
    addDialogClose(dialog, { help: HELP })
    document.body.appendChild(dialog)
    const $ = (sel) => dialog.querySelector(sel)
    const field = $('#share-url')
    const size = $('.share-size')
    const error = $('.error')
    const copy = $('#share-copy')
    const native = $('#share-native')
    const lock = $('#share-lock')
    const readOnly = $('#share-readonly')
    let link = ''
    let locked = false
    let password = ''

    function show(value) {
      link = value
      field.value = value
      error.textContent = ''
      size.textContent = ''
      copy.disabled = !value
      native.hidden = !value || typeof navigator.share !== 'function'
      if (!value) return
      const n = value.length
      if (n > MAX_LINK_LENGTH) {
        link = ''
        field.value = ''
        copy.disabled = true
        native.hidden = true
        error.textContent = T(
          `Too long for a link (${num(n)} characters, at most ${num(MAX_LINK_LENGTH)}): send the .bpmn file instead (Export > .bpmn).`,
          `Trop long pour un lien (${num(n)} caractères, ${num(MAX_LINK_LENGTH)} au plus) : envoyez plutôt le fichier .bpmn (Exporter > .bpmn).`)
        return
      }
      size.textContent = n > LONG_LINK_LENGTH
        ? T(`${num(n)} characters. Fine in a browser or an email, but some messaging apps cut long links.`, `${num(n)} caractères. Il passe dans un navigateur ou un mail, mais certaines messageries coupent les liens longs.`)
        : T(`${num(n)} characters.`, `${num(n)} caractères.`)
    }

    async function build(pw = '') {
      try {
        show(shareUrl(await encodeShare({ name, xml, readOnly: readOnly.checked }, pw), location.href))
        password = pw
        locked = !!pw
      } catch (err) {
        show('')
        error.textContent = T('The link could not be created: ', 'Lien impossible à créer : ') + err.message
      }
    }

    // Lecture seule : le lien est refait, avec le mot de passe déjà choisi s'il y en a un.
    readOnly.addEventListener('change', () => {
      if (lock.checked && !password) return
      build(lock.checked ? password : '')
    })
    lock.addEventListener('change', () => {
      $('.share-password').hidden = !lock.checked
      if (lock.checked) {
        show('')
        $('#share-pw-1').focus()
      } else build()
    })
    $('#share-encrypt').addEventListener('click', async () => {
      const pw = $('#share-pw-1').value
      if (pw.length < PASSWORD_MIN_LENGTH) { error.textContent = T(`At least ${PASSWORD_MIN_LENGTH} characters.`, `${PASSWORD_MIN_LENGTH} caractères au moins.`); return }
      if (pw !== $('#share-pw-2').value) { error.textContent = T('The two passwords differ.', 'Les deux mots de passe diffèrent.'); return }
      await build(pw)
    })
    $('form').addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!link) return
      try {
        await navigator.clipboard.writeText(link)
        size.textContent = T('Link copied.', 'Lien copié.')
      } catch {
        field.select()
        size.textContent = T('Copy refused by your browser: the link is selected, press Ctrl+C.', 'Copie refusée par votre navigateur : le lien est sélectionné, faites Ctrl+C.')
      }
      track('lien-partage-cree', { taille: sizeBand(link.length), mot_de_passe: locked ? 'oui' : 'non', lecture_seule: readOnly.checked ? 'oui' : 'non' })
    })
    native.addEventListener('click', async () => {
      try {
        await navigator.share({ title: name, url: link })
        track('lien-partage-cree', { taille: sizeBand(link.length), mot_de_passe: locked ? 'oui' : 'non', lecture_seule: readOnly.checked ? 'oui' : 'non', via: 'partage' })
      } catch { /* partage annulé */ }
    })
    // Entrée dans un champ de mot de passe chiffre le lien, au lieu de copier un lien vide.
    for (const input of dialog.querySelectorAll('.share-password input')) {
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        $('#share-encrypt').click()
      })
    }
    field.addEventListener('focus', () => field.select())
    dialog.addEventListener('close', () => dialog.remove())
    dialog.showModal()
    build()
  }
}

// Fragment de partage de l'adresse de la page, retiré tout de suite de l'adresse : il ne
// reste ni dans la barre ni dans l'historique de l'onglet, et le lien profond des
// sous-processus (src/deep-link.js) ne le lit pas. À appeler avant le premier import.
export function takeSharedFragment() {
  const fragment = shareFragment(location.hash)
  if (fragment) history.replaceState(history.state, '', location.pathname + location.search)
  return fragment
}

// Lien collé dans la barre d'adresse d'un onglet déjà ouvert : seul le fragment change.
export function onSharedFragment(callback) {
  window.addEventListener('hashchange', (e) => {
    const fragment = shareFragment(e.newURL)
    if (!fragment) return
    history.replaceState(history.state, '', location.pathname + location.search)
    callback(fragment)
  })
}

// Diagramme d'un lien reçu ({ name, xml, locked }), ou null si la personne renonce.
export async function readSharedFragment(fragment) {
  const locked = isLocked(fragment)
  if (!locked) return { ...(await decodeShare(fragment)), locked }
  const { askPassword } = await import('./encrypted-file.js')
  for (;;) {
    const password = await askPassword({
      title: T('Open a shared diagram', 'Ouvrir un diagramme partagé'),
      hint: T('This link is protected by a password. The password is used in your browser only. The opened diagram is not kept in the automatic save.',
        'Ce lien est protégé par un mot de passe. Le mot de passe n\'est utilisé que dans votre navigateur. Le diagramme ouvert n\'entre pas dans la sauvegarde automatique.'),
      help: HELP,
    })
    if (password === null) return null
    try {
      return { ...(await decodeShare(fragment, password)), locked }
    } catch (err) {
      if (err.message !== 'wrong password') throw err
      alert(T('Wrong password.', 'Mot de passe incorrect.'))
    }
  }
}
