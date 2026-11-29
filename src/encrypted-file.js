// Fichier .bpmn chiffré par mot de passe (Exporter > Fichier .bpmn chiffré, Ouvrir).
//
// Le chiffrement se fait dans le navigateur (Web Crypto) : AES-GCM 256 bits, clé tirée
// du mot de passe par PBKDF2-SHA-256 (600 000 tours, sel aléatoire). Le mot de passe
// n'est ni gardé ni envoyé : perdu, le fichier ne s'ouvre plus. Le fichier est un petit
// JSON (extension .bpmn.enc) que seul BPMN Pilot sait rouvrir.

import { T } from './i18n/lang.js'
import { addDialogClose } from './dialog-close.js'
import { deriveKey, PASSWORD_ITERATIONS, PASSWORD_MIN_LENGTH } from './password-key.js'

export const ENCRYPTED_EXT = 'bpmn.enc'
const FORMAT = 'bpmn-pilot-encrypted'
const ITERATIONS = PASSWORD_ITERATIONS
const MIN_LENGTH = PASSWORD_MIN_LENGTH

const b64 = (bytes) => btoa(String.fromCharCode(...bytes))
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export async function encryptText(text, password) {
  if (String(password).length < MIN_LENGTH) throw new Error('password too short')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, ITERATIONS)
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)))
  // Le bloc de données dépasse vite la limite d'arguments de String.fromCharCode : par morceaux.
  let bin = ''
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000))
  return JSON.stringify({
    format: FORMAT, version: 1,
    cipher: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256', iterations: ITERATIONS,
    salt: b64(salt), iv: b64(iv), data: btoa(bin),
  }, null, 1) + '\n'
}

export function isEncrypted(text) {
  return /^\s*\{/.test(text) && text.includes(`"${FORMAT}"`)
}

// Lève une erreur « wrong password » si le mot de passe ne convient pas.
export async function decryptText(content, password) {
  let box
  try { box = JSON.parse(content) } catch { throw new Error('not an encrypted BPMN Pilot file') }
  if (box?.format !== FORMAT || box.version !== 1) throw new Error('not an encrypted BPMN Pilot file')
  // Nombre de tours lu dans le fichier : borné, pour qu'un fichier forgé ne bloque pas l'onglet.
  const iterations = Number(box.iterations)
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 10000000) throw new Error('not an encrypted BPMN Pilot file')
  const key = await deriveKey(password, unb64(box.salt), iterations)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data))
    return new TextDecoder().decode(plain)
  } catch {
    throw new Error('wrong password')
  }
}

// Fenêtre de mot de passe. confirm : demander deux fois (chiffrement). title, hint et ok
// remplacent les textes du fichier chiffré (lien de partage protégé, src/share-dialog.js).
// Renvoie le mot de passe, ou null si on annule.
export function askPassword({ confirm = false, fileName = '', title = '', hint = '', ok = '', help = ['help.html#encrypted-file', 'aide.html#fichier-chiffre'] } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.id = 'password-dialog'
    dialog.innerHTML = `
      <form method="dialog">
        <h2></h2>
        <p class="hint"></p>
        <label>${T('Password', 'Mot de passe')}<input type="password" id="pw-1" autocomplete="${confirm ? 'new-password' : 'current-password'}" minlength="${MIN_LENGTH}" required></label>
        ${confirm ? `<label>${T('Confirm the password', 'Confirmer le mot de passe')}<input type="password" id="pw-2" autocomplete="new-password" required></label>` : ''}
        <p class="error" role="alert"></p>
        <div class="actions"><span class="grow"></span>
          <button type="button" class="btn" id="pw-cancel">${T('Cancel', 'Annuler')}</button>
          <button type="submit" class="btn primary" id="pw-ok"></button>
        </div>
      </form>`
    dialog.querySelector('h2').textContent = title || (confirm ? T('Encrypted .bpmn file', 'Fichier .bpmn chiffré') : T('Open an encrypted file', 'Ouvrir un fichier chiffré'))
    dialog.querySelector('#pw-ok').textContent = ok || (confirm ? T('Encrypt and save', 'Chiffrer et enregistrer') : T('Open', 'Ouvrir'))
    dialog.querySelector('.hint').textContent = hint || (confirm
      ? T(`AES-256 encryption in your browser. The password is neither kept nor sent: if lost, the file is unreadable. At least ${MIN_LENGTH} characters. Only BPMN Pilot opens this file.`,
        `Chiffrement AES-256 dans votre navigateur. Le mot de passe n'est ni conservé ni transmis : perdu, le fichier est illisible. ${MIN_LENGTH} caractères minimum. Seul BPMN Pilot ouvre ce fichier.`)
      : T(`${fileName} is encrypted. The password is used in your browser only. The opened diagram is not kept in the automatic save.`, `${fileName} est chiffré. Le mot de passe n'est utilisé que dans votre navigateur. Le diagramme ouvert n'entre pas dans la sauvegarde automatique.`))
    addDialogClose(dialog, { help })
    document.body.appendChild(dialog)
    const error = dialog.querySelector('.error')
    const first = dialog.querySelector('#pw-1')
    const done = (value) => { dialog.close(); dialog.remove(); resolve(value) }
    dialog.addEventListener('cancel', () => done(null))
    dialog.addEventListener('close', () => { if (dialog.isConnected) done(null) })
    dialog.querySelector('#pw-cancel').addEventListener('click', () => done(null))
    dialog.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault()
      const pw = first.value
      if (pw.length < MIN_LENGTH) { error.textContent = T(`At least ${MIN_LENGTH} characters.`, `${MIN_LENGTH} caractères au moins.`); return }
      if (confirm && pw !== dialog.querySelector('#pw-2').value) { error.textContent = T('The two passwords differ.', 'Les deux mots de passe diffèrent.'); return }
      done(pw)
    })
    dialog.showModal()
    first.focus()
  })
}
