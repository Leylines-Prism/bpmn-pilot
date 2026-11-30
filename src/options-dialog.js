// Fenêtre Options du co-pilote : le choix du fournisseur, son bloc (adresse, clé,
// modèles, boutons Tester et Lister), et le modèle du co-pilote. Un seul fournisseur
// est actif à la fois : les adresses et les clés des autres restent gardées.
// Même fenêtre en ligne et en version docker ; seul le texte sur la vie privée change.

import { PROVIDERS, providerBaseUrl } from './ai/providers.js'
import { bindKey, endpointOrigin, forgetKeys, keyMismatch, providerLabel, saveSettings, userModels } from './ai-settings.js'
import { isLocalAddress } from './ai/local-address.js'
import { confirmDialog } from './confirm-dialog.js'
import { T } from './i18n/lang.js'
import { trackOnce } from './analytics.js'
import { addDialogClose } from './dialog-close.js'
import { escapeHtml as esc } from './html-escape.js'

const HINTS = {
  online: {
    anthropic: T('Create an API key at console.anthropic.com. Calls go straight from this page to Anthropic.', 'Créez une clé API sur console.anthropic.com. Les appels partent directement de cette page vers Anthropic.'),
    openai: T('Create an API key at platform.openai.com. OpenAI does not always allow calls made from a web page: if "Test" fails, use the docker version.', "Créez une clé API sur platform.openai.com. OpenAI n'autorise pas toujours les appels faits depuis une page : si « Tester » échoue, utilisez la version docker."),
    mistral: T('Create an API key at console.mistral.ai. Calls go straight from this page to Mistral. For processing in the European Union, use the address https://api.eu.mistral.ai/v1 (billed 10% more).', "Créez une clé API sur console.mistral.ai. Les appels partent directement de cette page vers Mistral. Pour un traitement dans l'Union européenne, utilisez l'adresse https://api.eu.mistral.ai/v1 (facturée 10 % de plus)."),
    xai: T('Create an API key at console.x.ai. Calls go straight from this page to xAI. Grok reads PNG and JPEG images, not PDF files.', "Créez une clé API sur console.x.ai. Les appels partent directement de cette page vers xAI. Grok lit les images PNG et JPEG, pas les PDF."),
    ollama: T('Ollama must allow this page: start it with OLLAMA_ORIGINS={origin}. Pick a model that supports tool calls.', 'Ollama doit autoriser cette page : lancez-le avec la variable OLLAMA_ORIGINS={origin}. Choisissez un modèle qui sait appeler des outils.'),
    compat: T('LiteLLM, LM Studio, vLLM… The server must allow the origin {origin} (CORS setting). An https page can only call an https address, or localhost.', "LiteLLM, LM Studio, vLLM… Le serveur doit autoriser l'origine {origin} (réglage CORS). Une page en https ne peut appeler qu'une adresse en https, ou localhost."),
  },
  server: {
    anthropic: T('Create an API key at console.anthropic.com.', 'Créez une clé API sur console.anthropic.com.'),
    openai: T('Create an API key at platform.openai.com.', 'Créez une clé API sur platform.openai.com.'),
    mistral: T('Create an API key at console.mistral.ai. For processing in the European Union, use the address https://api.eu.mistral.ai/v1 (billed 10% more).', "Créez une clé API sur console.mistral.ai. Pour un traitement dans l'Union européenne, utilisez l'adresse https://api.eu.mistral.ai/v1 (facturée 10 % de plus)."),
    xai: T('Create an API key at console.x.ai. Grok reads PNG and JPEG images, not PDF files.', 'Créez une clé API sur console.x.ai. Grok lit les images PNG et JPEG, pas les PDF.'),
    ollama: T('Address as seen from the server. If it runs in docker, try http://host.docker.internal:11434/v1. Pick a model that supports tool calls.', "Adresse vue depuis le serveur. S'il s'exécute dans Docker, essayez http://host.docker.internal:11434/v1. Choisissez un modèle qui sait appeler des outils."),
    compat: T('LiteLLM, LM Studio, vLLM… Address as seen from the server.', 'LiteLLM, LM Studio, vLLM… Adresse vue depuis le serveur.'),
  },
}

// Nom de l'hébergeur de la version en ligne (VITE_SITE_HOST, par exemple « GitHub Pages »).
const SITE_HOST = (import.meta.env.VITE_SITE_HOST || '').trim()

const PRIVACY = {
  online:
    T('Your API keys and settings stay in your browser. Your messages and your diagram go straight to the chosen provider, which bills you at its own rates. ', 'Vos clés API et vos réglages restent dans votre navigateur. Vos messages et votre diagramme partent directement chez le fournisseur choisi, qui vous facture selon son tarif. ') +
    (SITE_HOST
      ? T(`Neither this site nor its host (${SITE_HOST}) receives your keys or your diagrams.`, `Ni ce site ni son hébergeur (${SITE_HOST}) ne reçoivent vos clés ni vos diagrammes.`)
      : T('Neither this site nor its host receives your keys or your diagrams.', 'Ni ce site ni son hébergeur ne reçoivent vos clés ni vos diagrammes.')),
  server:
    T('Your API keys and settings stay in your browser. With each message, the key goes to your server, which passes it on to the provider without storing it. The provider receives your messages and your diagram, and bills you at its own rates.', "Vos clés API et vos réglages restent dans votre navigateur. À chaque message, la clé part vers votre serveur, qui la transmet au fournisseur sans l'enregistrer. Le fournisseur reçoit vos messages et votre diagramme, et vous facture selon son tarif."),
}


// mode : « online » ou « server ». serverModels : modèles réglés sur le serveur.
// test(connection) : renvoie la liste des modèles, ou lève une erreur au message lisible.
// onSave(settings) : appelé après l'enregistrement.
export function createOptionsDialog({ mode, test, onSave, onForget }) {
  const origin = location.origin
  const dialog = document.createElement('dialog')
  dialog.id = 'options-dialog'
  dialog.setAttribute('aria-labelledby', 'options-title')
  dialog.innerHTML = `
    <form method="dialog">
      <h2 id="options-title">${T('Co-pilot options', "Options du co-pilote")}</h2>
      <p class="hint intro-keys">${T('Choose a provider, paste the key if needed and click Test: the list of models fills in.', 'Choisissez un fournisseur, collez la clé si nécessaire et cliquez sur Tester : la liste des modèles se remplit.')}</p>
      <label class="field"><span>${T('Provider', 'Fournisseur')}</span><select id="options-provider">
        ${PROVIDERS.map((p) => `<option value="${p.id}">${esc(p.id === 'compat' ? T('OpenAI-compatible', 'Compatible OpenAI') : p.label)}</option>`).join('')}
      </select></label>
      <div class="providers">
        <div class="provider server-block" data-id="server" hidden>
          <p class="hint server-hint">${T('Models set up in the server variables (Docker stack or mcp/.env). The server holds their keys.', 'Modèles réglés dans les variables du serveur (pile Docker ou mcp/.env). Le serveur garde leurs clés.')}</p>
          <p class="server-only-note">${T('API keys provided by the server: entering keys in your browser is off (BROWSER_KEYS=on turns it back on).', 'Clés API fournies par le serveur : la saisie dans votre navigateur est désactivée (BROWSER_KEYS=on la rétablit).')}</p>
        </div>
        ${PROVIDERS.map(
          (p) => `
        <div class="provider" data-id="${p.id}" hidden>
          <div class="p-body">
            ${p.customLabel ? `<label class="field"><span>${T('Display name', 'Nom affiché')}</span><input type="text" class="p-label" maxlength="60" placeholder="${T('For example: LiteLLM', 'Par exemple : LiteLLM')}" /></label>` : ''}
            <label class="field"><span>${T('Address', 'Adresse')}</span><input type="url" class="p-url" spellcheck="false" placeholder="${esc(p.baseUrl || 'http://localhost:4000/v1')}" /></label>
            <label class="field"><span>${T('API key', 'Clé API')}${p.needsKey ? '' : T(' (optional)', ' (facultative)')}</span><input type="password" class="p-key" spellcheck="false" autocomplete="off" placeholder="${esc(p.keyHint || '')}" /></label>
            <div class="field"><span>${T('Models', 'Modèles')}</span>
              <div class="p-models"></div>
              <div class="p-add-row"><input type="text" class="p-add" spellcheck="false" placeholder="${T('Add a model by its id', 'Ajouter un modèle par son identifiant')}" aria-label="${T('Id of the model to add', 'Identifiant du modèle à ajouter')}" /><button type="button" class="btn p-add-btn" title="${T('Add a model missing from the list, by its id', 'Ajouter un modèle absent de la liste, par son identifiant')}">${T('Add', 'Ajouter')}</button></div>
            </div>
            <div class="p-actions">
              <button type="button" class="btn p-test" title="${T('Check the address and the key, then load the models', 'Vérifier l\'adresse et la clé, puis charger les modèles')}">${T('Test', 'Tester')}</button>
              <button type="button" class="btn p-list" title="${T('Show every model the provider offers', 'Afficher tous les modèles proposés par le fournisseur')}">${T('List models', 'Lister les modèles')}</button>
              <span class="p-result" role="status"></span>
            </div>
            <p class="hint p-hint">${esc(HINTS[mode][p.id]).replaceAll('{origin}', esc(origin))}</p>
          </div>
        </div>`,
        ).join('')}
      </div>
      <section class="destination" aria-labelledby="options-dest-title">
        <h3 id="options-dest-title">${T('Where requests go', 'Destination des requêtes')}</h3>
        <dl>
          <dt>${T('Provider', 'Fournisseur')}</dt><dd class="d-provider"></dd>
          <dt>${T('Address', 'Adresse')}</dt><dd class="d-address"></dd>
          <dt>${T('Transport', 'Transport')}</dt><dd class="d-transport"></dd>
          <dt>${T('Route', 'Trajet')}</dt><dd class="d-route"></dd>
          <dt>${T('API key', 'Clé API')}</dt><dd class="d-key"></dd>
        </dl>
        <p class="hint">${T('Each request to the co-pilot sends your messages, the diagram and the attached files to this address.', 'Chaque demande au co-pilote envoie vos messages, le diagramme et les fichiers joints à cette adresse.')}</p>
      </section>
      <label class="field default-model"><span>${T('Co-pilot model', 'Modèle du co-pilote')}</span><select id="options-default"></select></label>
      <div class="assist-row">
        <label><input type="checkbox" id="options-assist" /> ${T('Review the request, correct automatically and compare with the request', 'Critique de la demande, autocorrection et relecture')}</label>
        <p class="hint">${T('Before drawing, the model lists ambiguities. After, it fixes failed checks (two rounds at most), then compares the diagram with your words. Each step costs calls and time. The check report and traceability stay displayed.', 'Avant le dessin, le modèle relève les ambiguïtés. Après, il corrige les contrôles échoués (deux tours au plus), puis compare le diagramme à vos mots. Chaque étape coûte des appels et du temps. Le rapport de contrôle et la traçabilité restent affichés.')}</p>
      </div>
      <div class="keys-row">
        <label><input type="checkbox" id="options-remember" /> ${T('Remember API keys on your device', 'Se souvenir des clés API sur votre appareil')}</label>
        <span class="grow"></span>
        <button type="button" class="btn" id="options-forget" title="${T('Remove every API key stored in your browser', 'Supprimer toutes les clés API gardées dans votre navigateur')}">${T('Clear API keys', 'Effacer les clés API')}</button>
      </div>
      <p class="hint privacy">${esc(PRIVACY[mode])} ${T('Without the box above, keys are forgotten when the tab is closed. Either way they are stored unencrypted, readable by any script running on this page: use dedicated keys with a spending cap.', "Sans la case ci-dessus, les clés sont oubliées à la fermeture de l'onglet. Dans les deux cas, elles sont gardées sans chiffrement, lisibles par tout script exécuté sur cette page : utilisez des clés dédiées, avec un plafond de dépense.")}</p>
      <div class="actions">
        <span class="grow"></span>
        <button type="button" class="btn" id="options-cancel">${T('Cancel', 'Annuler')}</button>
        <button type="button" class="btn primary" id="options-save">${T('Save', 'Enregistrer')}</button>
      </div>
    </form>`
  addDialogClose(dialog, { help: ['help.html#keys', 'aide.html#cles'] })
  document.body.append(dialog)

  let draft = null
  let live = null // réglages en cours d'usage, reçus à l'ouverture
  let serverModels = []
  const blocks = new Map([...dialog.querySelectorAll('.provider:not(.server-block)')].map((el) => [el.dataset.id, el]))
  const serverBlock = dialog.querySelector('.server-block')
  const providerSelect = dialog.querySelector('#options-provider')
  // Choix « Modèles du serveur » : seulement si le serveur en propose (version docker).
  const serverOption = new Option(T('Server models', 'Modèles du serveur'), 'server')
  const defaultSelect = dialog.querySelector('#options-default')
  const remember = dialog.querySelector('#options-remember')
  const dest = dialog.querySelector('.destination')
  const assist = dialog.querySelector('#options-assist')

  const read = (id) => {
    const el = blocks.get(id)
    const s = draft.providers[id]
    const url = el.querySelector('.p-url')
    // Adresse d'Ollama sans /v1 : complétée, et montrée telle qu'elle sera appelée.
    s.baseUrl = url.value.trim() ? providerBaseUrl(id, url.value) : ''
    if (s.baseUrl !== url.value.trim()) url.value = s.baseUrl
    s.apiKey = el.querySelector('.p-key').value.trim()
    const label = el.querySelector('.p-label')
    if (label) s.label = label.value.trim()
  }

  function renderModels(id) {
    const box = blocks.get(id).querySelector('.p-models')
    const models = draft.providers[id].models
    box.replaceChildren(
      ...models.map((m, i) => {
        const row = document.createElement('label')
        row.innerHTML = `<input type="checkbox" ${m.on ? 'checked' : ''} /> <span></span>`
        row.querySelector('span').textContent = m.label === m.id ? m.id : `${m.label} (${m.id})`
        row.querySelector('input').addEventListener('change', (e) => {
          models[i].on = e.target.checked
          renderDefault()
        })
        return row
      }),
    )
    if (!models.length) box.textContent = T('No models: "List models" asks the provider for them.', 'Aucun modèle : « Lister les modèles » les demande au fournisseur.')
  }

  function renderDefault() {
    const options = draft.active === 'server' ? serverModels : userModels(draft)
    defaultSelect.replaceChildren()
    const groups = new Map()
    for (const m of options) {
      let group = groups.get(m.provider)
      if (!group) {
        group = document.createElement('optgroup')
        group.label = m.providerLabel
        groups.set(m.provider, group)
        defaultSelect.append(group)
      }
      group.append(new Option(m.label, m.id))
    }
    if (!options.length) defaultSelect.append(new Option(T('No model yet: test the connection of the provider', 'Aucun modèle pour l\'instant : testez la connexion du fournisseur'), ''))
    defaultSelect.value = options.some((m) => m.id === draft.defaultModel) ? draft.defaultModel : options[0]?.id || ''
    defaultSelect.disabled = !options.length
  }

  function renderBlock(id) {
    const el = blocks.get(id)
    const s = draft.providers[id]
    el.querySelector('.p-url').value = s.baseUrl
    el.querySelector('.p-key').value = s.apiKey
    const label = el.querySelector('.p-label')
    if (label) label.value = s.label
    showStatus(id)
    renderModels(id)
  }

  function connection(id) {
    read(id)
    const s = draft.providers[id]
    const def = PROVIDERS.find((p) => p.id === id)
    return { provider: id, label: providerLabel(id, draft), format: def.format, baseUrl: s.baseUrl, apiKey: s.apiKey || null }
  }

  async function runTest(id, { fill }) {
    const el = blocks.get(id)
    const result = el.querySelector('.p-result')
    const conn = connection(id)
    const def = PROVIDERS.find((p) => p.id === id)
    if (!conn.baseUrl) return showResult(result, false, T('Enter the address first.', "Indiquez d'abord l'adresse."))
    if (def.needsKey && !conn.apiKey) return showResult(result, false, T('Paste the API key first.', "Collez d'abord la clé API."))
    if (!(await confirmKeyDestination(id))) return showResult(result, false, T('Test cancelled: the key was not sent.', "Test annulé : la clé n'a pas été envoyée."))
    const buttons = el.querySelectorAll('.p-test, .p-list')
    buttons.forEach((b) => (b.disabled = true))
    showResult(result, null, T('Connecting…', 'Connexion…'))
    try {
      const models = await test(conn)
      draft.providers[id].verified = true
      // Fournisseur réellement connecté : seulement son type, jamais la clé ni l'adresse.
      trackOnce('fournisseur-connecte', { fournisseur: id })
      if (fill) {
        const current = draft.providers[id].models
        const on = new Set(current.filter((m) => m.on).map((m) => m.id))
        // Les modèles cochés restent, même absents de la liste reçue.
        const kept = current.filter((m) => m.on && !models.some((x) => x.id === m.id))
        // Un libellé déjà connu (« Mistral Large ») l'emporte sur l'identifiant brut.
        const labels = new Map(current.filter((m) => m.label && m.label !== m.id).map((m) => [m.id, m.label]))
        draft.providers[id].models = [...kept, ...models.map((m) => ({ ...m, label: m.label === m.id ? labels.get(m.id) || m.label : m.label, on: on.has(m.id) }))]
        renderModels(id)
        showResult(result, true, T(`${models.length} model${models.length > 1 ? 's' : ''} received: tick the ones to offer.`, `${models.length} modèle${models.length > 1 ? 's' : ''} reçu${models.length > 1 ? 's' : ''} : cochez ceux à proposer.`))
      } else {
        showResult(result, true, T(`Connected: ${models.length} model${models.length > 1 ? 's' : ''} available.`, `Connexion réussie : ${models.length} modèle${models.length > 1 ? 's' : ''} disponible${models.length > 1 ? 's' : ''}.`))
      }
      renderDefault()
    } catch (err) {
      draft.providers[id].verified = false
      renderDefault()
      showResult(result, false, err.message)
    } finally {
      buttons.forEach((b) => (b.disabled = false))
    }
  }

  // Clé saisie pour une autre adresse que celle du bloc : elle n'y part qu'après
  // confirmation. Une clé neuve se lie à l'adresse de son premier envoi.
  async function confirmKeyDestination(id) {
    bindKey(id, draft)
    const mismatch = keyMismatch(id, draft)
    if (!mismatch) {
      renderDestination()
      return true
    }
    const label = providerLabel(id, draft)
    const ok = await confirmDialog({
      title: T('Send the API key to a new address?', "Envoyer la clé API à une nouvelle adresse ?"),
      message: T(
        `The ${label} key was entered for ${hostOf(mismatch.from)}. The address is now ${mismatch.to}. This server will receive the key, your messages and the diagram. Confirm only if you trust it.`,
        `La clé ${label} a été saisie pour ${hostOf(mismatch.from)}. L'adresse est maintenant ${mismatch.to}. Ce serveur recevra la clé, vos messages et le diagramme. Ne confirmez que si vous lui faites confiance.`,
      ),
      confirm: T('Send the key there', "Y envoyer la clé"),
    })
    if (ok) draft.providers[id].keyOrigin = mismatch.to
    renderDestination()
    return ok
  }

  const hostOf = (origin) => {
    try {
      return new URL(origin).host
    } catch {
      return origin
    }
  }

  // Encadré « Destination des requêtes » : fournisseur, adresse, transport, trajet et clé
  // du fournisseur affiché, mis à jour à chaque frappe.
  function renderDestination() {
    const set = (cls, text, warn = false) => {
      const dd = dest.querySelector(cls)
      dd.textContent = text
      dd.classList.toggle('warn', warn)
    }
    if (draft.active === 'server') {
      set('.d-provider', T('Server models', 'Modèles du serveur'))
      set('.d-address', T('Set on your server', 'Réglée sur votre serveur'))
      dest.querySelector('.d-address').title = ''
      set('.d-transport', T('Set on your server', 'Réglé sur votre serveur'))
      set('.d-route', T('Your server calls the provider', 'Votre serveur appelle le fournisseur'))
      set('.d-key', T('Held by the server, never sent to your browser', "Gardée par le serveur, jamais envoyée à votre navigateur"))
      return
    }
    const id = draft.active
    const s = draft.providers[id]
    const def = PROVIDERS.find((p) => p.id === id)
    const origin = endpointOrigin(s.baseUrl)
    set('.d-provider', providerLabel(id, draft))
    set('.d-address', origin ? hostOf(origin) : T('Not set yet', 'Pas encore indiquée'))
    dest.querySelector('.d-address').title = s.baseUrl || ''
    const local = origin && isLocalAddress(origin)
    if (!origin) set('.d-transport', '…')
    else if (origin.startsWith('https:')) set('.d-transport', T('HTTPS, encrypted', 'HTTPS, chiffré'))
    else if (local) set('.d-transport', T('HTTP, unencrypted, on your local network', 'HTTP, non chiffré, sur votre réseau local'))
    else set('.d-transport', T('HTTP, unencrypted: the key and your messages travel in clear text', 'HTTP, non chiffré : la clé et vos messages circulent en clair'), true)
    set('.d-route', mode === 'online'
      ? T('Straight from your browser', 'Directement depuis votre navigateur')
      : T('Through your server, which passes the call on without storing the key', "Par votre serveur, qui relaie l'appel sans garder la clé"))
    const mismatch = keyMismatch(id, draft)
    if (!s.apiKey) set('.d-key', def.needsKey ? T('Not entered yet', 'Pas encore saisie') : T('None', 'Aucune'))
    else if (mismatch) set('.d-key', T(`Entered for ${hostOf(mismatch.from)}: you will be asked before it is sent to ${hostOf(mismatch.to)}`, `Saisie pour ${hostOf(mismatch.from)} : confirmation demandée avant tout envoi à ${hostOf(mismatch.to)}`), true)
    else if (s.keyOrigin) set('.d-key', T(`Tied to ${hostOf(s.keyOrigin)}`, `Liée à ${hostOf(s.keyOrigin)}`))
    else set('.d-key', T('Tied to this address at the first test', "Liée à cette adresse au premier test"))
  }

  // État d'un bloc : connexion déjà testée, ou test à faire avant que ses modèles
  // soient proposés.
  function showStatus(id) {
    const el = blocks.get(id)
    const s = draft.providers[id]
    const result = el.querySelector('.p-result')
    if (s.verified) showResult(result, true, T('Connection tested.', 'Connexion testée.'))
    else showResult(result, null, T('Test the connection to offer its models.', 'Testez la connexion pour proposer ses modèles.'))
  }

  function showResult(el, ok, text) {
    el.textContent = ok === true ? `✓ ${text}` : ok === false ? `✗ ${text}` : text
    el.className = `p-result${ok === true ? ' ok' : ok === false ? ' failed' : ''}`
  }

  // Affiche le bloc du fournisseur actif, et lui seul.
  function showActive() {
    providerSelect.value = draft.active
    serverBlock.hidden = draft.active !== 'server'
    for (const [id, el] of blocks) el.hidden = id !== draft.active
    renderDestination()
  }

  providerSelect.addEventListener('change', () => {
    draft.active = providerSelect.value
    showActive()
    renderDefault()
  })

  for (const [id, el] of blocks) {
    for (const input of el.querySelectorAll('.p-url, .p-key, .p-label')) {
      input.addEventListener('input', () => {
        read(id)
        // Clé saisie de nouveau : elle se liera à l'adresse de son premier envoi.
        if (input.classList.contains('p-key')) draft.providers[id].keyOrigin = null
        // Autre adresse ou autre clé : la connexion est à tester de nouveau.
        if (!input.classList.contains('p-label') && draft.providers[id].verified) {
          draft.providers[id].verified = false
          showStatus(id)
        }
        renderDefault()
        renderDestination()
      })
    }
    // « Tester » remplit aussi la liste tant qu'elle est vide.
    el.querySelector('.p-test').addEventListener('click', () => runTest(id, { fill: !draft.providers[id].models.length }))
    el.querySelector('.p-list').addEventListener('click', () => runTest(id, { fill: true }))
    const addInput = el.querySelector('.p-add')
    const add = () => {
      const value = addInput.value.trim()
      if (!value) return
      const models = draft.providers[id].models
      const found = models.find((m) => m.id === value)
      if (found) found.on = true
      else models.push({ id: value, label: value, on: true })
      addInput.value = ''
      renderModels(id)
      renderDefault()
    }
    el.querySelector('.p-add-btn').addEventListener('click', add)
    addInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        add()
      }
    })
  }

  defaultSelect.addEventListener('change', () => (draft.defaultModel = defaultSelect.value || null))
  dialog.querySelector('#options-forget').addEventListener('click', () => {
    forgetKeys(draft)
    // Aussi les réglages en cours d'usage : la fenêtre peut se fermer sans Enregistrer.
    if (live) forgetKeys(live)
    for (const el of blocks.values()) el.querySelector('.p-key').value = ''
    renderDefault()
    renderDestination()
    onForget?.()
  })
  dialog.querySelector('#options-cancel').addEventListener('click', () => dialog.close())
  dialog.querySelector('#options-save').addEventListener('click', async () => {
    for (const id of blocks.keys()) read(id)
    // Une clé liée à une autre adresse n'est enregistrée qu'après confirmation.
    for (const id of blocks.keys()) {
      if (!keyMismatch(id, draft)) continue
      if (draft.active !== id) {
        draft.active = id
        showActive()
        renderDefault()
      }
      if (!(await confirmKeyDestination(id))) {
        showResult(blocks.get(id).querySelector('.p-result'), false, T('Not saved: confirm the new address, or enter the key again.', 'Rien enregistré : confirmez la nouvelle adresse, ou saisissez la clé de nouveau.'))
        blocks.get(id).querySelector('.p-url').focus()
        return
      }
    }
    draft.remember = remember.checked
    draft.assist = assist.checked
    draft.defaultModel = defaultSelect.value || null
    saveSettings(draft)
    dialog.close()
    onSave(draft)
  })

  return {
    open(settings, { server = [], browserKeys = true } = {}) {
      live = settings
      draft = structuredClone(settings)
      serverModels = server
      // Le serveur fournit ses clés et refuse celles du navigateur : seuls ses modèles restent.
      const serverOnly = !browserKeys && server.length > 0
      dialog.classList.toggle('server-keys-only', serverOnly)
      providerSelect.disabled = serverOnly
      if (serverOnly) draft.active = 'server'
      if (server.length) providerSelect.prepend(serverOption)
      else serverOption.remove()
      // Sans choix enregistré (ou avec les modèles du serveur, absents ici) : ceux du
      // serveur s'il en a, sinon le premier fournisseur de la liste.
      if (!draft.active || (draft.active === 'server' && !server.length)) draft.active = server.length ? 'server' : PROVIDERS[0].id
      for (const id of blocks.keys()) renderBlock(id)
      showActive()
      remember.checked = draft.remember
      assist.checked = draft.assist !== false
      renderDefault()
      dialog.showModal()
    },
  }
}
