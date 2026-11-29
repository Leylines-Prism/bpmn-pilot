// Règle commune de chevauchement entre deux formes : celle du contrôle de lisibilité
// (diagram-checks.js), reprise par les garde-fous du menu Aligner (align-guard.js).
// Un contact ou un pixel de débord ne compte pas.

export const PAD = 2

// a et b : { x, y, w, h }.
export const intersects = (a, b, pad = PAD) =>
  a.x + pad < b.x + b.w && b.x + pad < a.x + a.w && a.y + pad < b.y + b.h && b.y + pad < a.y + a.h
