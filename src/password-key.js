// Clé AES-GCM 256 bits tirée d'un mot de passe (PBKDF2-SHA-256), commune au fichier .bpmn
// chiffré (src/encrypted-file.js) et au lien de partage protégé (src/share-link.js).
// Ce module ne dépend de rien : il tourne dans la page et dans les tests.

export const PASSWORD_ITERATIONS = 600000
export const PASSWORD_MIN_LENGTH = 8

export async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
