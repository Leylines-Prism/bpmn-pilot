// Nettoyage du XML BPMN envoyé par un modèle, avant de le lire.
//
// Le serveur MCP de draw.io (github.com/jgraph/drawio-mcp, shared/repair-xml.js) a mesuré que
// le texte autour du document est une des fautes les plus fréquentes des modèles : bloc de
// code Markdown, phrase avant ou après, balise de fin répétée. Le lecteur de bpmn-moddle
// accepte déjà un « & » nu ou un « < » dans un attribut, mais il signale le texte autour, et
// une balise de fin répétée le fait échouer. Tout ce qui est hors du premier élément
// <definitions> est donc retiré ; la déclaration XML de tête est gardée.
//
// Le code ici est écrit pour BPMN Pilot, rien n'est repris de draw.io. Rend { xml, repairs } :
// repairs nomme le nettoyage fait, vide si le texte est déjà propre.

const ROOT_OPEN = /<(?:[\w.-]+:)?definitions[\s>]/
const ROOT_CLOSE = /<\/(?:[\w.-]+:)?definitions\s*>/g

export function repairBpmnXml(text) {
  const xml = String(text ?? '')
  const open = xml.search(ROOT_OPEN)
  if (open < 0) return { xml, repairs: [] }
  ROOT_CLOSE.lastIndex = open
  const m = ROOT_CLOSE.exec(xml)
  const close = m ? m.index + m[0].length : xml.length
  const head = xml.slice(0, open)
  const decl = head.match(/<\?xml[^?]*\?>/)?.[0] || ''
  if (!head.replace(decl, '').trim() && !xml.slice(close).trim()) return { xml, repairs: [] }
  return { xml: (decl ? `${decl}\n` : '') + xml.slice(open, close), repairs: ['text around the XML removed'] }
}
