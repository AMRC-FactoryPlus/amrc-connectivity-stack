/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The derived metric form's pictures: one for each kind, each window
 * function and each trigger. They are fixed SVG text, drawn in
 * currentColor where they take the text colour.
 */

const bars = [0, 1, 2, 3, 4, 5]
  .map(i => `<rect x="${6 + i * 18}" y="16" width="14" height="24" rx="2"${i === 3 ? ' fill="currentColor"' : ''}/>`)
  .join('')

export const KIND_ICONS = {
  Scale: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="3"><line x1="8" y1="48" x2="112" y2="40" opacity=".35"/><line x1="8" y1="48" x2="112" y2="8"/></svg>',
  Bit: `<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5">${bars}</svg>`,
  Map: '<svg viewBox="0 0 120 56" fill="currentColor"><rect x="6" y="8" width="22" height="9" rx="2"/><rect x="6" y="24" width="22" height="9" rx="2"/><rect x="6" y="40" width="22" height="9" rx="2"/><g stroke="currentColor" stroke-width="2.5" fill="none"><path d="M34 12h20M34 28h20M34 44h20"/></g><rect x="60" y="8" width="54" height="9" rx="2" opacity=".4"/><rect x="60" y="24" width="54" height="9" rx="2" opacity=".7"/><rect x="60" y="40" width="54" height="9" rx="2" opacity=".4"/></svg>',
  Formula: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="6"/><circle cx="12" cy="44" r="6"/><path d="M18 12 C36 12 36 28 48 28M18 44 C36 44 36 28 48 28"/><rect x="48" y="14" width="40" height="28" rx="6"/><path d="M88 28h24"/></svg>',
  Window: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="68" y="4" width="48" height="48" rx="3" fill="currentColor" opacity=".18" stroke="none"/><polyline opacity=".55" points="4,34 14,22 24,30 34,16 44,32 54,20 64,30 74,18 84,34 94,22 104,30 114,20"/><line x1="68" x2="116" y1="26" y2="26" stroke-width="3.5"/></svg>',
  Count: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="4,46 18,46 18,18 28,18 28,46 54,46 54,18 64,18 64,46 90,46 90,18 100,18 100,46 116,46"/><g fill="currentColor" stroke="none" font-size="13" font-weight="600"><text x="19" y="13">1</text><text x="55" y="13">2</text><text x="91" y="13">3</text></g></svg>',
  Time_Between: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5"><polyline opacity=".55" points="4,48 20,48 20,28 28,28 28,48 92,48 92,28 100,28 100,48 116,48"/><path d="M24 12h72M24 5v14M96 5v14" stroke-width="3"/></svg>',
  Time_In_State: '<svg viewBox="0 0 120 56" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="64" y="14" width="52" height="34" fill="currentColor" opacity=".22" stroke="none"/><polyline points="4,48 24,48 24,14 44,14 44,48 64,48 64,14 116,14"/></svg>',
}

const fn = body => `<svg viewBox="0 0 16 12">${body}</svg>`

export const WINDOW_ICONS = {
  Mean: fn('<polyline points="0,8 4,4 8,9 12,3 16,7" fill="none" stroke="currentColor" opacity=".5"/><line x1="0" x2="16" y1="6" y2="6" stroke="currentColor" stroke-width="1.8"/>'),
  Min: fn('<polyline points="0,4 4,8 8,3 12,10 16,5" fill="none" stroke="currentColor"/><circle cx="12" cy="10" r="1.8" fill="currentColor"/>'),
  Max: fn('<polyline points="0,8 4,4 8,9 12,2 16,7" fill="none" stroke="currentColor"/><circle cx="12" cy="2" r="1.8" fill="currentColor"/>'),
  Sum: fn('<text x="3" y="11" font-size="12" fill="currentColor">Σ</text>'),
  Rate: fn('<line x1="1" y1="11" x2="15" y2="1" stroke="currentColor" stroke-width="1.8"/>'),
  Samples: fn('<g fill="currentColor"><circle cx="2" cy="6" r="1.5"/><circle cx="6" cy="6" r="1.5"/><circle cx="10" cy="6" r="1.5"/><circle cx="14" cy="6" r="1.5"/></g>'),
  Time_True: fn('<rect x="5" y="2" width="7" height="8" fill="currentColor" opacity=".3"/><polyline points="0,10 5,10 5,2 12,2 12,10 16,10" fill="none" stroke="currentColor"/>'),
  Edges: fn('<polyline points="0,10 4,10 4,2 8,2 8,10 12,10 12,2 16,2" fill="none" stroke="currentColor"/>'),
}

/* Input lanes above, the published value below. Grey is slate-300 and
 * slate-500, blue is blue-600. */
const LANE = '#cbd5e1'
const IN = '#64748b'
const OUT = '#2563eb'

export const TRIGGER_ICONS = {
  Change: `<svg viewBox="0 0 200 40" fill="none" stroke-width="1.5"><line x1="4" x2="196" y1="10" y2="10" stroke="${LANE}"/><line x1="4" x2="196" y1="30" y2="30" stroke="${LANE}"/><g fill="${IN}"><circle cx="40" cy="10" r="4"/><circle cx="110" cy="10" r="4"/><circle cx="160" cy="10" r="4"/></g><g fill="${OUT}"><circle cx="54" cy="30" r="4"/><circle cx="124" cy="30" r="4"/><circle cx="174" cy="30" r="4"/></g><path d="M40 14l12 12M110 14l12 12M160 14l12 12" stroke="${OUT}"/></svg>`,
  All: `<svg viewBox="0 0 200 40" fill="none" stroke-width="1.5"><g stroke="${LANE}"><line x1="4" x2="196" y1="6" y2="6"/><line x1="4" x2="196" y1="17" y2="17"/><line x1="4" x2="196" y1="34" y2="34"/></g><rect x="60" y="1" width="44" height="21" rx="3" fill="#dbeafe"/><g fill="${IN}"><circle cx="66" cy="6" r="3.5"/><circle cx="96" cy="17" r="3.5"/><circle cx="150" cy="6" r="3.5"/></g><circle cx="104" cy="34" r="4" fill="${OUT}"/></svg>`,
  Interval: `<svg viewBox="0 0 200 40" fill="none"><line x1="4" x2="196" y1="10" y2="10" stroke="${LANE}"/><line x1="4" x2="196" y1="30" y2="30" stroke="${LANE}"/><g fill="${IN}"><circle cx="30" cy="10" r="3"/><circle cx="72" cy="10" r="3"/><circle cx="84" cy="10" r="3"/><circle cx="150" cy="10" r="3"/></g><g fill="${OUT}">${[20, 60, 100, 140, 180].map(x => `<circle cx="${x}" cy="30" r="4"/>`).join('')}</g></svg>`,
}

/** The trigger cards, in order, with their titles and subtitles. */
export const TRIGGER_CARDS = [
  { on: 'Change', title: 'When an input changes', sub: 'then wait' },
  { on: 'All', title: 'When all inputs update', sub: 'within a time' },
  { on: 'Interval', title: 'On a timer', sub: 'every period' },
]
