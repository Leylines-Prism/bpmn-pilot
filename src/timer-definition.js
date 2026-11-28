// Réglage d'une minuterie (TimerEventDefinition) en ISO 8601, lisible par Camunda 7 et 8 :
// durée « P5D », « PT4H » ; cycle « R3/PT1H » ; date « 2026-12-24T09:00:00Z ».
const DURATION = /^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/
const CYCLE = /^R\d*\/.+/

export const TIMER_KINDS = { timeDuration: 'duration', timeCycle: 'cycle', timeDate: 'date' }

// Type de réglage d'une valeur, ou null si elle n'est pas de l'ISO 8601 accepté.
export function timerKind(value) {
  const v = String(value || '').trim()
  if (DURATION.test(v)) return 'timeDuration'
  if (CYCLE.test(v) && v.split('/').slice(1).every((p) => DURATION.test(p) || !Number.isNaN(Date.parse(p)))) return 'timeCycle'
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v))) return 'timeDate'
  return null
}

// Réglage actuel : { kind: 'duration' | 'cycle' | 'date', value } ou null.
export function timerOf(definition) {
  for (const [prop, kind] of Object.entries(TIMER_KINDS)) {
    const body = definition?.[prop]?.body?.trim()
    if (body) return { kind, value: body }
  }
  return null
}

export function isTimerDefinition(definition) {
  return definition?.$type === 'bpmn:TimerEventDefinition'
}
