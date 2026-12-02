/*
 * ACS Admin
 * The edge cluster platform as the Platform Manager shows it
 * Copyright 2026 University of Sheffield
 *
 * Everything here is a pure function of what the Cluster Manager
 * returns (docs/architecture/edge-management/platform-manager.md), so
 * the pages and the unit tests share it. Times are passed in, so the
 * copy can be tested. Every string from the service is shown as text.
 */

/* ---------- words ---------- */

export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

/** A version as people read it: "v1.37.2+k3s1" is "1.37.2". */
export function short (v) {
  if (v == null || v === '') return null
  return String(v).replace(/^v/, '').replace(/\+.*$/, '')
}

const minor = v => {
  const m = /^(\d+)\.(\d+)/.exec(short(v) ?? '')
  return m ? Number(m[2]) : null
}

/* Compare two versions: negative if a is older. */
export function compare_versions (a, b) {
  const pa = (short(a) ?? '').split(/[.-]/).map(Number)
  const pb = (short(b) ?? '').split(/[.-]/).map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

/* ---------- times ---------- */

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = n => String(n).padStart(2, '0')

const date_of = t => {
  if (t == null) return null
  const d = t instanceof Date ? t : new Date(t)
  return isNaN(d) ? null : d
}

/** "14:02", in the browser's time. */
export const clock = t => {
  const d = date_of(t)
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : ''
}

/** "28 Nov 2026". */
export const full_date = t => {
  const d = date_of(t)
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : ''
}

/** "12 Nov". */
export const day_month = t => {
  const d = date_of(t)
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : ''
}

const same_day = (a, b) => a.getFullYear() === b.getFullYear()
  && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** "today 14:02", or "28 Nov 2026 16:20" on another day. */
export function when (t, now = new Date()) {
  const d = date_of(t)
  if (!d) return ''
  return same_day(d, date_of(now)) ? `today ${clock(d)}` : `${full_date(d)} ${clock(d)}`
}

const capital = s => s ? s[0].toUpperCase() + s.slice(1) : s

/** How long ago, in words: "40 seconds", "4 hours", "3 days". */
export function ago (t, now = new Date()) {
  const d = date_of(t)
  if (!d) return null
  const s = Math.max(0, Math.round((date_of(now) - d) / 1000))
  if (s < 60) return plural(s, 'second')
  const m = Math.floor(s / 60)
  if (m < 60) return plural(m, 'minute')
  const h = Math.floor(m / 60)
  if (h < 48) return plural(h, 'hour')
  return plural(Math.floor(h / 24), 'day')
}

/** A step's length: "13 min", "1 h 5 min". */
export function took (from, to) {
  const a = date_of(from), b = date_of(to)
  if (!a || !b) return null
  const m = Math.max(0, Math.round((b - a) / 60000))
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

/* ---------- settings ---------- */

export const MODES = ['follow', 'approve', 'off']
export const RINGS = ['canary', 'early', 'main']
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const DAY_LABEL = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }

export const MODE = {
  follow: { label: 'Follow', means: 'Steps start by themselves.', long: 'Steps start by themselves. This is the default.' },
  approve: { label: 'Approve each step', means: 'Each step waits for approval.', long: 'Each step waits until someone approves it.' },
  off: { label: 'Off', means: 'Report only. No steps start.', long: 'Report only. No steps start.' },
}

export const RING = {
  canary: 'Steps reach this cluster first.',
  early: 'Steps reach this cluster after the canary ring.',
  main: 'Steps reach this cluster last.',
}

/** The window a cluster with no setting has: every day 05:00 to
 * 03:30 UTC, which avoids the Gateway Depot's 04:00 reboot. */
export const DEFAULT_WINDOW = Object.freeze({
  days: [...DAYS], start: '05:00', end: '03:30', timezone: 'UTC',
})

/** A cluster's settings with the defaults filled in. */
export function settings_view (s = {}) {
  s ??= {}
  return {
    mode: MODES.includes(s.mode) ? s.mode : 'follow',
    ring: RINGS.includes(s.ring) ? s.ring : 'main',
    window: s.window === 'any' ? 'any' : (s.window ?? DEFAULT_WINDOW),
    hold: s.hold ?? null,
    approved: s.approved ?? null,
  }
}

/** A window as text: "Any time", "Sat 22:00 to 02:00", "Every day
 * 05:00 to 03:30". `zone` adds the time zone. */
export function window_text (w, { zone = false } = {}) {
  if (!w || w === 'any') return 'Any time'
  const days = DAYS.filter(d => w.days?.includes(d))
  const which = days.length === 7 ? 'Every day' : days.map(d => DAY_LABEL[d]).join(', ')
  const text = `${which} ${w.start} to ${w.end}`
  return zone ? `${text} (${w.timezone ?? 'UTC'})` : text
}

const valid_zone = tz => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz })
    return true
  }
  catch {
    return false
  }
}

/** The edit form's values from saved settings. */
export function form_of (settings) {
  const s = settings_view(settings)
  const w = s.window === 'any' ? null : s.window
  return {
    mode: s.mode,
    ring: s.ring,
    windowed: !!w,
    days: [...(w?.days ?? ['sat'])],
    start: w?.start ?? '22:00',
    end: w?.end ?? '02:00',
    timezone: w?.timezone ?? 'UTC',
  }
}

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

/** Why the edit form can't be saved, or null. */
export function form_problem (form) {
  if (!MODES.includes(form.mode)) return 'Pick a mode.'
  if (!RINGS.includes(form.ring)) return 'Pick a ring.'
  if (!form.windowed) return null
  if (!form.days?.length) return 'Pick at least one day for the window.'
  if (!TIME.test(form.start ?? '') || !TIME.test(form.end ?? ''))
    return 'Window times are 24-hour HH:MM, such as 22:00.'
  if (form.start === form.end) return 'The window must open and close at different times.'
  if (!form.timezone?.trim() || !valid_zone(form.timezone.trim()))
    return 'The time zone must be a name such as UTC or Europe/London.'
  return null
}

/** The body of PUT v1/cluster/:c/platform from the form. */
export function settings_of (form) {
  return {
    mode: form.mode,
    ring: form.ring,
    window: form.windowed
      ? {
          days: DAYS.filter(d => form.days.includes(d)),
          start: form.start,
          end: form.end,
          timezone: form.timezone.trim(),
        }
      : 'any',
  }
}

/** Why a hold can't be sent, or null. */
export function hold_problem (reason) {
  const r = (reason ?? '').trim()
  if (!r) return 'Give a reason, so other people know why the cluster is held.'
  if (r.length > 500) return 'Keep the reason under 500 characters.'
  return null
}

/** When a closed window next opens, as "Sat 5 Dec 22:00" in the
 * window's own time zone, or null. */
export function next_window (w, now = new Date()) {
  if (!w || w === 'any' || !w.days?.length || !TIME.test(w.start ?? '')) return null
  let parts
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: w.timezone ?? 'UTC', weekday: 'short', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date_of(now))
  }
  catch {
    return null
  }
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]))
  const today = DAYS.indexOf(p.weekday.toLowerCase().slice(0, 3))
  const hm = `${pad(Number(p.hour) % 24)}:${p.minute}`
  for (let d = 0; d < 8; d++) {
    const day = DAYS[(today + d) % 7]
    if (!w.days.includes(day)) continue
    if (d === 0 && w.start <= hm) continue
    const date = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + d))
    return `${DAY_NAMES[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${w.start}`
  }
  return null
}

/* ---------- status ---------- */

/** The status vocabulary. The colour is on the icon only, so status
 * never depends on colour alone. */
export const STATUS = {
  'on-pin': { label: 'On pin', icon: 'circle-check', colour: 'text-green-600' },
  stepping: { label: 'Stepping', icon: 'circle-notch', colour: 'text-slate-700', spin: true },
  'waiting-window': { label: 'Waiting for window', icon: 'clock', colour: 'text-amber-600' },
  'waiting-approval': { label: 'Waiting for approval', icon: 'circle-question', colour: 'text-amber-600' },
  'waiting-ring': { label: 'Waiting for ring', icon: 'layer-group', colour: 'text-amber-600' },
  held: { label: 'Held', icon: 'circle-pause', colour: 'text-slate-600' },
  blocked: { label: 'Blocked', icon: 'triangle-exclamation', colour: 'text-red-500' },
  'below-floor': { label: 'Below the floor', icon: 'ban', colour: 'text-red-500' },
  reinstall: { label: 'Reinstall needed', icon: 'rotate-right', colour: 'text-red-500' },
  'reported-only': { label: 'Reported only', icon: 'circle-info', colour: 'text-slate-400', muted: true },
  off: { label: 'Off', icon: 'power-off', colour: 'text-slate-400', muted: true },
  none: { label: 'No report yet', icon: 'circle-minus', colour: 'text-slate-400', muted: true },
}

/** Why a cluster is blocked, as the Platform Manager page spells it. */
export const REASONS = {
  'step-failed': 'step failed',
  'image-pull': 'image pull',
  'node-not-ready': 'node NotReady',
  'no-report': 'no report',
  'repo-check': 'repo check',
  'no-controller': 'no upgrade controller',
}

/** A cluster's status key, or 'none' for one that has never reported. */
export const status_of = state => STATUS[state?.status] ? state.status : 'none'

/** The status to show. `reason` spells out why a cluster is blocked,
 * as the Platform Manager page does. */
export function status_view (state, { reason = false } = {}) {
  const key = status_of(state)
  const view = { key, ...STATUS[key] }
  if (reason && key === 'blocked' && REASONS[state.reason])
    view.label = `Blocked: ${REASONS[state.reason]}`
  return view
}

/* The order of the attention list, then everything else. */
const ORDER = [
  'blocked', 'waiting-approval', 'reinstall', 'below-floor', 'held',
  'stepping', 'waiting-window', 'waiting-ring',
  'on-pin', 'off', 'reported-only', 'none',
]
const REASON_ORDER = Object.keys(REASONS)

/** Where a cluster sorts: the attention order first, then clusters in
 * progress, then clusters on the pin. Lower sorts first. */
export function rank (state) {
  const key = status_of(state)
  const r = key === 'blocked' ? REASON_ORDER.indexOf(state.reason) : 0
  return ORDER.indexOf(key) * 10 + (r < 0 ? 9 : r)
}

/** Which filter tab a cluster is in, besides All. */
export function group_of (state) {
  const key = status_of(state)
  if (['blocked', 'waiting-approval', 'reinstall', 'below-floor', 'held'].includes(key)) return 'attention'
  if (['stepping', 'waiting-window', 'waiting-ring'].includes(key)) return 'progress'
  if (key === 'on-pin') return 'on-pin'
  if (key === 'reported-only') return 'reported'
  return 'other'
}

/* ---------- steps and nodes ---------- */

const KIND = { k3s: 'k3s', flux: 'Flux' }

/** "k3s 1.36.6 to 1.37.2", or "k3s 1.37.2" with no start. */
export function step_text (step) {
  if (!step) return null
  const kind = KIND[step.kind] ?? step.kind
  return step.from ? `${kind} ${short(step.from)} to ${short(step.to)}` : `${kind} ${short(step.to)}`
}

/** Where a k3s step has got to across its nodes. */
export function step_progress (step, hosts = []) {
  const moving = [...(step?.servers ?? []), ...(step?.agents ?? [])]
  const by = new Map((hosts ?? []).map(h => [h.hostname, h]))
  const done = moving.filter(n => short(by.get(n)?.k8s_version) === short(step?.to))
  const current = moving.find(n => !done.includes(n)) ?? null
  return {
    moving, done, current,
    total: moving.length,
    index: Math.min(done.length + 1, moving.length),
  }
}

const PASSED = ['ok', 'passed', 'pulled', 'done']
const FAILED = ['failed', 'error']

/** A node's pull test for the next k3s step: { state: passed, failed,
 * running or none, reason, checked }. */
export function pull_of (state, hostname) {
  const pull = state?.pull
  const h = pull?.hosts?.[hostname]
  if (!h) return { state: 'none', reason: null, checked: pull?.checked ?? null }
  const s = PASSED.includes(h.state) ? 'passed' : FAILED.includes(h.state) ? 'failed' : 'running'
  return { state: s, reason: h.reason ?? null, checked: h.checked ?? pull.checked ?? null }
}

/** "Pull test passed on 3 of 3 nodes.", or '' when there is no test. */
export function pull_summary (state, hosts = []) {
  if (!state?.pull?.hosts) return ''
  const names = step_progress(state.step, hosts).moving
  const which = names.length ? names : (hosts ?? []).map(h => h.hostname)
  const passed = which.filter(n => pull_of(state, n).state === 'passed').length
  return `Pull test passed on ${passed} of ${plural(which.length, 'node')}.`
}

/** The distribution a node's version names, for clusters that aren't
 * k3s. */
export function distribution (version) {
  const v = String(version ?? '')
  if (/\+k3s/.test(v)) return 'k3s'
  if (/\+rke2/.test(v)) return 'RKE2'
  if (/-eks/.test(v)) return 'EKS'
  if (/-gke/.test(v)) return 'GKE'
  return 'Kubernetes'
}

const DISTRIBUTIONS = { k3s: 'k3s', rke2: 'RKE2', microk8s: 'MicroK8s', eks: 'EKS', gke: 'GKE', aks: 'AKS' }

/** The k3s column: "1.37.2", "1.36.6 and 1.33.9" when nodes differ, or
 * "Kubernetes 1.33.5" for a cluster that isn't k3s. */
export function k3s_text (hosts = []) {
  const versions = [...new Set((hosts ?? []).map(h => h.k8s_version).filter(Boolean))]
  if (!versions.length) return '-'
  versions.sort((a, b) => compare_versions(b, a))
  const dist = distribution(versions[0])
  const list = versions.map(short).join(' and ')
  return dist === 'k3s' ? list : `${dist} ${list}`
}

/** The node furthest behind its control plane, for a cluster that
 * needs a reinstall: { hostname, version, behind, plane }. */
export function laggard (hosts = []) {
  const planes = (hosts ?? []).filter(h => h.control_plane)
  const plane = planes.map(h => minor(h.k8s_version)).filter(m => m != null).sort((a, b) => b - a)[0]
  if (plane == null) return null
  const behind = (hosts ?? []).filter(h => !h.control_plane && minor(h.k8s_version) != null)
    .map(h => ({ hostname: h.hostname, version: short(h.k8s_version), behind: plane - minor(h.k8s_version) }))
    .sort((a, b) => b.behind - a.behind)[0]
  if (!behind || behind.behind <= 0) return null
  const cp = planes.find(h => minor(h.k8s_version) === plane)
  return { ...behind, plane: short(cp.k8s_version) }
}

const not_ready_plane = hosts => (hosts ?? []).find(h => h.control_plane && h.ready === false)

/** What a node is doing in the current k3s step: { label, tone,
 * detail }, or null when there is no k3s step under way. */
export function node_part (host, state, hosts = []) {
  const step = state?.step
  const key = status_of(state)
  const failed = key === 'blocked' && state.reason === 'step-failed'
  if (step?.kind !== 'k3s' || (key !== 'stepping' && !failed)) return null
  const p = step_progress(step, hosts)
  if (!p.moving.includes(host.hostname)) return { label: 'Not in this step', tone: 'muted' }
  if (p.done.includes(host.hostname)) return { label: 'Done', tone: 'ok' }
  if (host.hostname === p.current) {
    if (failed) return { label: 'Failed', tone: 'bad' }
    if (step.phase === 'pull') return { label: 'Pull test', tone: 'busy' }
    return { label: host.ready === false ? 'Restarting' : 'Upgrading', tone: 'busy' }
  }
  const at = p.moving.indexOf(host.hostname)
  const before = p.moving[at - 1]
  return { label: 'Next', tone: 'muted', detail: before && before === p.current ? `after ${before}` : null }
}

/* ---------- the path to the pin ---------- */

const PHASE = { check: 'Check', migrate: 'Migrate', switch: 'Switch', verify: 'Verify', pull: 'Pull test', plans: 'Upgrade' }

const BLOCKED_MARK = {
  'image-pull': "Can't pull image",
  'step-failed': 'Failed',
  'node-not-ready': 'Node NotReady',
  'no-report': 'No report',
  'repo-check': 'Repo check failed',
  'no-controller': 'No upgrade controller',
}

const label_of = s => `${KIND[s.kind] ?? s.kind} ${short(s.to)}`

/* Every step the cluster has taken or will take, oldest first: the
 * finished steps in its history, then its path to the pin. */
function steps_of (state) {
  const path = state?.path ?? []
  const ids = new Set(path.map(s => s.id))
  const past = [...(state?.history ?? [])].reverse()
    .filter(h => h.result === 'done' && !ids.has(h.id))
    .map(h => ({ id: h.id, kind: h.kind, to: h.to, state: 'done' }))
  /* A step done twice (after a failure) shows once. */
  const seen = new Set()
  return [...past, ...path].filter(s => {
    if (seen.has(s.id)) return false
    seen.add(s.id)
    return true
  })
}

/** The stepper on the cluster's Platform tab: [{ label, sub, mark }]
 * where mark is done, running, waiting, blocked, held or pending. */
export function path_view (state, { settings, hosts = [], pin, now = new Date() } = {}) {
  const key = status_of(state)
  if (['reported-only', 'none'].includes(key)) return []
  const p = pin ?? state?.pin
  if (key === 'below-floor') {
    return [
      { label: 'Flux and k3s by hand', sub: 'With the written guide', mark: 'blocked' },
      { label: 'Steps by central ACS', sub: 'Worked out once the cluster is above the floor', mark: 'pending' },
      { label: `k3s ${short(p?.k3s) ?? ''}`.trim(), sub: p?.flux ? `Pin, with Flux ${short(p.flux)}` : 'Pin', mark: 'pending' },
    ]
  }

  const finished = new Map((state?.history ?? []).filter(h => h.result === 'done').map(h => [h.id, h.finished]))
  let steps = steps_of(state)
  if (key === 'reinstall') {
    const lag = laggard(hosts)
    const done = steps.filter(s => s.state === 'done')
    const last = steps[steps.length - 1]
    steps = [
      ...done,
      { id: 'reinstall', label: `Reinstall ${lag?.hostname ?? 'the gateway'}`, sub: 'Through Gateway Depot', mark: 'blocked' },
      ...(last && last.state !== 'done' ? [{ ...last, state: 'pending' }] : []),
    ]
  }

  const s = settings_view(settings)
  let after_current = false
  const items = steps.map(st => {
    if (st.mark) return st
    const item = { label: label_of(st), sub: '', mark: 'pending' }
    if (st.state === 'done') {
      item.mark = 'done'
      const f = finished.get(st.id)
      item.sub = f ? `Done ${day_month(f)}` : 'Done'
    }
    else if (st.state === 'current') {
      after_current = true
      switch (key) {
        case 'stepping': {
          item.mark = 'running'
          const phase = state.step?.phase
          if (st.kind === 'k3s' && phase !== 'pull') {
            const pr = step_progress(state.step, hosts)
            item.sub = pr.total ? `Node ${pr.index} of ${pr.total}` : 'Running'
          }
          else item.sub = PHASE[phase] ? `${PHASE[phase]} running` : 'Running'
          break
        }
        case 'waiting-window':
          item.mark = 'waiting'
          item.sub = next_window(s.window, now) ?? 'Waiting for the window'
          break
        case 'waiting-approval':
          item.mark = 'waiting'
          item.sub = 'Needs approval'
          break
        case 'waiting-ring':
          item.mark = 'waiting'
          item.sub = 'After earlier rings'
          break
        case 'held':
          item.mark = 'held'
          item.sub = 'Held'
          break
        case 'blocked':
          item.mark = 'blocked'
          item.sub = BLOCKED_MARK[state.reason] ?? 'Blocked'
          if (state.reason === 'step-failed' && st.kind === 'k3s') {
            const pr = step_progress(state.step, hosts)
            if (pr.total) item.sub = `Failed, node ${pr.index} of ${pr.total}`
          }
          break
        case 'off':
          item.sub = 'Off'
          break
        default:
          item.sub = 'Next'
      }
    }
    else {
      item.sub = after_current && key === 'stepping' ? 'Next' : 'Later'
      if (key === 'stepping' && after_current) after_current = false
    }
    return item
  })
  if (items.length) {
    const last = items[items.length - 1]
    if (!last.sub.startsWith('Through')) {
      const rest = last.sub === 'Later' || last.sub === 'Next' ? '' : last.sub
      last.sub = rest ? `Pin. ${rest}` : 'Pin'
    }
  }
  return items
}

/** The line above the stepper: "Step 5 of 5. ..." */
export function path_summary (state, items) {
  const tail = 'Each step changes Flux or k3s, never both.'
  const at = items.findIndex(i => ['running', 'waiting', 'blocked', 'held'].includes(i.mark))
  if (at < 0 || status_of(state) === 'reinstall') return tail
  return `Step ${at + 1} of ${items.length}. ${tail}`
}

/** The small segments in the estate table: done, current, blocked or
 * pending for each step. Empty when the cluster has no path. */
export function segments (state) {
  const key = status_of(state)
  if (['reinstall', 'below-floor', 'reported-only', 'off', 'none'].includes(key)) return []
  return steps_of(state).map(s => {
    if (s.state === 'done') return 'done'
    if (s.state !== 'current') return 'pending'
    if (key === 'blocked') return 'blocked'
    if (key === 'held') return 'pending'
    return 'current'
  })
}

/** The few words beside the segments. */
export function path_text (c, now = new Date()) {
  const state = c.state
  const key = status_of(state)
  const step = state?.step
  const to = step ? label_of(step) : null
  switch (key) {
    case 'on-pin': return state.since ? `since ${full_date(state.since)}` : 'on the pin'
    case 'stepping': {
      if (step?.kind === 'k3s' && step.phase !== 'pull') {
        const p = step_progress(step, c.hosts)
        return p.total ? `${to}, node ${p.index} of ${p.total}` : to
      }
      return `${to}, ${(PHASE[step?.phase] ?? 'step').toLowerCase()} running`
    }
    case 'waiting-window': {
      const at = next_window(settings_view(c.settings).window, now)
      return at ? `${to}, ${at}` : to
    }
    case 'waiting-approval': return to ? `next ${to}` : 'next step ready'
    case 'waiting-ring': return to ? `${to} after earlier rings` : 'after earlier rings'
    case 'held': return to ? `next ${to}` : 'held'
    case 'blocked':
      switch (state.reason) {
        case 'image-pull': return to ? `${to} can't pull` : "can't pull the image"
        case 'step-failed': return to ? `${to} failed` : 'step failed'
        case 'node-not-ready': {
          const n = not_ready_plane(c.hosts)
          return n ? `${n.hostname} NotReady` : 'node NotReady'
        }
        case 'no-report': {
          const a = ago(c.reported, now)
          return a ? `no report for ${a}` : 'no report'
        }
        case 'repo-check': return to ? `${to} repo check failed` : 'repo check failed'
        case 'no-controller': return 'no upgrade controller'
        default: return 'blocked'
      }
    case 'reinstall': {
      const lag = laggard(c.hosts)
      return lag ? `${lag.hostname} is ${plural(lag.behind, 'minor')} behind` : 'a gateway needs reinstalling'
    }
    case 'below-floor': return 'needs the written guide'
    case 'reported-only': return 'not k3s, never upgraded'
    case 'off': return 'mode is Off'
    default: return 'no report yet'
  }
}

/* ---------- what a person should read and do ---------- */

/** What to do about each block. */
export const TODO = {
  'image-pull': 'Make the image reachable from the node, for example by adding it to the registry mirror. The step starts by itself once the pull test passes.',
  'node-not-ready': 'Check the k3s service and the network on the node. No k3s step starts while a control-plane node is NotReady, and the step starts by itself once it is Ready.',
  'no-report': 'Check the cluster has power and can reach central ACS. Steps carry on by themselves when it reports again.',
  'step-failed': 'Fix the cause, then hold and resume the cluster to try the step again. A failed step stays blocked until someone resumes it.',
  'repo-check': "Change the file named above to an API version the new Flux supports and commit it to the cluster's repo. The step starts by itself once the check passes.",
  'no-controller': "Upgrade the cluster's edge chart, which adds system-upgrade-controller. Steps start by themselves after that.",
}
export const TODO_REINSTALL = "Reinstall the gateway through Gateway Depot. It rejoins on the cluster's k3s version, and steps to the pin carry on."
/** The written guide for a cluster below the floor. */
export const FLOOR_GUIDE = 'https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/blob/main/docs/architecture/edge-management/platform-manager.md'

export const TODO_FLOOR = 'Bring Flux and k3s up to the oldest versions this release steps from, by hand with the written guide. Steps to the pin start by themselves after that.'

const restarts = (state, hosts) => {
  if (state?.step?.kind !== 'k3s') return 'No node restarts.'
  const n = step_progress(state.step, hosts).total || (hosts ?? []).length
  return n === 1
    ? 'The step restarts 1 node, and its edge agents stop for a few minutes.'
    : `The step restarts ${n} nodes in turn, control plane first, and edge agents on each node stop for a few minutes.`
}

/** Who held a cluster, when and why: "Held by r.patel on 28 Nov 2026
 * 16:20". */
export function held_by (hold) {
  if (!hold) return 'Held'
  const parts = ['Held']
  if (hold.by) parts.push(`by ${hold.by}`)
  if (hold.at) parts.push(`on ${full_date(hold.at)} ${clock(hold.at)}`)
  return parts.join(' ')
}

function blocked_text (c) {
  const state = c.state
  if (state.detail) return state.detail
  const step = step_text(state.step)
  switch (state.reason) {
    case 'image-pull': return `A node can't pull the upgrade image for ${label_of(state.step ?? { kind: 'k3s', to: '' })}.`
    case 'node-not-ready': {
      const n = not_ready_plane(c.hosts)
      return n ? `Control-plane node ${n.hostname} is NotReady.` : 'A control-plane node is NotReady.'
    }
    case 'no-report': return 'The cluster has stopped reporting.'
    case 'step-failed': return step ? `${step} failed.` : 'A step failed.'
    case 'repo-check': return "A file in the cluster's repo uses an API version the next Flux removes."
    case 'no-controller': return "The cluster doesn't run system-upgrade-controller, so k3s can't be stepped."
    default: return 'The cluster is blocked.'
  }
}

/** A row of the Needs attention list: { text, quote, error, todo,
 * action }. action is open, approve, resume, depot or guide. */
export function attention_of (c, now = new Date()) {
  const state = c.state
  const key = status_of(state)
  const s = settings_view(c.settings)
  const step = step_text(state?.step)
  const manage = c.manage === true
  switch (key) {
    case 'blocked': {
      let text = blocked_text(c)
      if (state.reason === 'no-report' && c.reported && !state.detail)
        text = `No report for ${ago(c.reported, now)}. Last report ${full_date(c.reported)} ${clock(c.reported)}.`
      return { text, error: state.error ?? null, todo: TODO[state.reason] ?? null, action: 'open' }
    }
    case 'waiting-approval': {
      const window = s.window === 'any' ? 'at any time' : `inside the window (${window_text(s.window)})`
      const todo = [
        restarts(state, c.hosts).replace(/^The step r/, 'R'),
        `It runs ${window}.`,
        pull_summary(state, c.hosts),
      ].filter(Boolean).join(' ')
      return { text: step ? `Next step: ${step}.` : 'A step is ready.', todo, action: manage ? 'approve' : 'open' }
    }
    case 'reinstall': {
      const lag = laggard(c.hosts)
      const text = state.detail ?? (lag
        ? `Gateway ${lag.hostname} is on k3s ${lag.version}, ${plural(lag.behind, 'minor version')} behind its control plane (${lag.plane}).`
        : 'A gateway is too far behind its control plane to step.')
      return { text, todo: 'That is too far to step. Reinstall the gateway through Gateway Depot.', action: 'depot' }
    }
    case 'below-floor': {
      const flux = short(c.flux?.version ?? state?.current?.flux)
      const text = state.detail ?? (flux
        ? `Flux ${flux} is older than this release steps from, so central ACS can't step this cluster.`
        : "This cluster is older than this release steps from, so central ACS can't step it.")
      return { text, todo: 'Move it up by hand with the written guide. Steps start by themselves after that.', action: 'guide' }
    }
    case 'held': {
      const hold = s.hold
      const text = hold?.reason ? `${held_by(hold)}: "${hold.reason}"` : `${held_by(hold)}.`
      const todo = step ? `No new step starts. Next step when resumed: ${step}.` : 'No new step starts.'
      return { text, todo, action: manage ? 'resume' : 'open' }
    }
    default:
      return null
  }
}

/** The status card on the cluster's Platform tab: { headline, detail,
 * quote, error, todo, actions }. actions lists approve, hold and
 * resume, only for people who may manage the cluster. */
export function card_view ({ state, settings, hosts = [], manage = false, now = new Date() } = {}) {
  const key = status_of(state)
  const s = settings_view(settings)
  const step = state?.step
  const st = step_text(step)
  const pin = state?.pin
  const out = { headline: '', detail: '', quote: null, error: null, todo: null, actions: [] }
  const started = step?.started ? ` Started ${when(step.started, now)}.` : ''
  switch (key) {
    case 'on-pin': {
      const k3s = short(pin?.k3s), flux = short(pin?.flux)
      out.headline = k3s && flux ? `On the pin: k3s ${k3s} and Flux ${flux}` : 'On the pin'
      const last = (state.history ?? []).find(h => h.result === 'done')?.finished ?? state.since
      out.detail = [
        hosts.length ? `All ${plural(hosts.length, 'node')} ${hosts.length === 1 ? 'is' : 'are'} on k3s ${k3s}.` : '',
        last ? `The last step finished on ${full_date(last)}.` : '',
        'Nothing happens here until central ACS is upgraded.',
      ].filter(Boolean).join(' ')
      break
    }
    case 'stepping': {
      if (step?.kind === 'k3s') {
        const p = step_progress(step, hosts)
        if (step.phase === 'pull') {
          out.headline = `${st}, pull test running`
          out.detail = `Every node pulls the upgrade image before any node restarts.${started}`
        }
        else {
          out.headline = p.total ? `${st}, node ${p.index} of ${p.total}` : st
          out.detail = state.detail ?? `${p.current ? `${p.current} is upgrading. ` : ''}Edge agents on a node stop for a few minutes while it restarts.${started}`
        }
      }
      else {
        const phase = step?.phase
        out.headline = `${st}, ${(PHASE[phase] ?? 'step').toLowerCase()} running`
        const to = short(step?.to)
        out.detail = state.detail ?? ({
          check: `Central ACS is checking the cluster's repo for API versions Flux ${to} removes.`,
          migrate: `Flux is moving its stored API versions to the ones Flux ${to} needs. Flux ${to} installs after that.`,
          switch: `Flux ${to} is installing.`,
          verify: `Waiting for every Flux controller to report ${to}.`,
        }[phase] ?? `Flux is moving to ${to}.`) + ` No node restarts.${started}`
      }
      out.actions = ['hold']
      break
    }
    case 'waiting-window': {
      const at = next_window(s.window, now)
      out.headline = at ? `${st} starts ${at}` : `${st} waits for the window`
      out.detail = [
        `Nodes restart only inside the maintenance window (${window_text(s.window, { zone: true })}).`,
        restarts(state, hosts),
        pull_summary(state, hosts),
      ].filter(Boolean).join(' ')
      out.actions = ['hold']
      break
    }
    case 'waiting-approval': {
      out.headline = `${st} is ready to start`
      out.detail = [
        'This cluster is set to Approve each step.',
        restarts(state, hosts),
        s.window === 'any' ? 'It can run at any time.' : `It runs inside the window (${window_text(s.window, { zone: true })}).`,
        pull_summary(state, hosts),
      ].filter(Boolean).join(' ')
      out.actions = ['approve', 'hold']
      break
    }
    case 'waiting-ring': {
      const n = state.waiting_for?.length ?? 0
      out.headline = `${st} waits for earlier rings`
      out.detail = `Waiting for ${plural(n, 'cluster')} in earlier rings to reach ${short(step?.to)}. This cluster is in ring ${s.ring}.`
      out.actions = ['hold']
      break
    }
    case 'held': {
      out.headline = held_by(s.hold)
      out.quote = s.hold?.reason ?? null
      out.detail = `No new step starts while the cluster is held.${st ? ` Next step when resumed: ${st}.` : ''}`
      out.actions = ['resume']
      break
    }
    case 'blocked': {
      out.headline = blocked_text({ state, hosts })
      out.detail = {
        'image-pull': `Every node must pass the pull test before a k3s step starts.${state.pull?.checked ? ` Tested ${when(state.pull.checked, now)}.` : ''}`,
        'node-not-ready': 'No k3s step starts while a control-plane node is NotReady.',
        'no-report': "Central ACS sends no step to a cluster that isn't reporting. The versions below are the last known.",
        'step-failed': `${step?.started ? `Started ${when(step.started, now)}. ` : ''}A failed step also stops this step in later rings.`,
        'repo-check': 'Central ACS checks every file in the cluster\'s repo before a Flux step.',
        'no-controller': 'k3s steps need system-upgrade-controller on the cluster.',
      }[state.reason] ?? ''
      out.error = state.error ?? null
      out.todo = TODO[state.reason] ?? null
      if (state.reason === 'step-failed') out.actions = ['hold']
      break
    }
    case 'below-floor': {
      const flux = short(state.current?.flux)
      out.headline = state.detail ?? (flux ? `Flux ${flux} is below the floor` : 'This cluster is below the floor')
      const k3s = k3s_text(hosts)
      out.detail = `Central ACS can only step clusters at or above the oldest versions this release knows, so this cluster has no steps yet.${k3s !== '-' ? ` It is on k3s ${k3s}.` : ''}`
      out.todo = TODO_FLOOR
      break
    }
    case 'reinstall': {
      const lag = laggard(hosts)
      out.headline = state.detail ?? (lag
        ? `Gateway ${lag.hostname} is ${plural(lag.behind, 'k3s minor version')} behind its control plane`
        : 'A gateway is too far behind its control plane')
      out.detail = "k3s moves one minor version per step, and a node this far behind its control plane can't be stepped. No step starts on this cluster until the gateway is reinstalled."
      out.todo = lag ? TODO_REINSTALL.replace('the gateway', lag.hostname) : TODO_REINSTALL
      break
    }
    case 'reported-only': {
      const k = k3s_text(hosts)
      const flux = short(state.current?.flux)
      out.headline = `${k}, reported only`
      out.detail = `This cluster does not run k3s, so central ACS reports its versions and never upgrades it.${flux ? ` Flux is on ${flux}.` : ''} There is no path to the pin, and mode, ring, window and hold don't apply.`
      break
    }
    case 'off': {
      out.headline = 'Steps are off for this cluster'
      out.detail = `The mode is Off, so central ACS reports this cluster's versions and starts no step.${pin ? ` This release pins k3s ${short(pin.k3s)} and Flux ${short(pin.flux)}.` : ''}`
      break
    }
    default:
      out.headline = 'No report yet'
      out.detail = "The Cluster Manager hasn't had a platform report from this cluster. Reports arrive every few minutes once edge-sync runs."
  }
  if (!manage) out.actions = []
  return out
}

/** The Resume dialog's sentence. */
export function resume_text ({ state, settings, hosts = [] }) {
  const s = settings_view(settings)
  const hold = s.hold
  const parts = []
  if (hold) parts.push(hold.reason ? `${held_by(hold)}: "${hold.reason}"` : `${held_by(hold)}.`)
  if (status_of(state) === 'blocked' && state.reason === 'step-failed')
    parts.push('Resuming also clears the failed step, so it is tried again.')
  const st = step_text(state?.step)
  if (st) parts.push(`The next step is ${st}. ${restarts(state, hosts).replace(/^The step /, 'It ')}`)
  else parts.push('There is no step waiting, so nothing starts straight away.')
  return parts.join(' ')
}

/* ---------- the nodes table and step history ---------- */

/** The Platform tab's node rows: each host with its pull test and its
 * part in the current step. */
export function node_rows (hosts = [], state) {
  return (hosts ?? []).map(h => ({
    ...h,
    version: short(h.k8s_version),
    target: state?.step?.kind === 'k3s' && short(h.k8s_version) !== short(state.step.to)
      && step_progress(state.step, hosts).moving.includes(h.hostname) ? short(state.step.to) : null,
    pull: pull_of(state, h.hostname),
    part: node_part(h, state, hosts),
  }))
}

const approved_by = (settings, step) => {
  const a = settings_view(settings).approved
  return a?.step === step.id && a.by ? `Approved by ${a.by}` : 'Follow'
}

/** The step history, newest first, with the step under way on top. */
export function history_rows (state, { settings, now = new Date() } = {}) {
  const rows = (state?.history ?? []).map(h => ({
    id: h.id,
    started: capital(when(h.started, now)),
    step: step_text(h),
    result: h.result === 'failed' ? 'failed' : 'done',
    took: took(h.started, h.finished),
    by: !h.by || h.by === 'follow' ? 'Follow' : `Approved by ${h.by}`,
  }))
  const step = state?.step
  if (status_of(state) === 'stepping' && step?.started && !rows.some(r => r.id === step.id)) {
    rows.unshift({
      id: step.id,
      started: capital(when(step.started, now)),
      step: step_text(step),
      result: 'running',
      took: `${took(step.started, now)} so far`,
      by: approved_by(settings, step),
    })
  }
  return rows
}

/* ---------- the estate ---------- */

/** One row of the All edge clusters table. */
export function row_of (c, names, now = new Date()) {
  const state = c.state
  const s = settings_view(c.settings)
  const view = status_view(state)
  const stale = status_of(state) === 'blocked' && state.reason === 'no-report'
  return {
    uuid: c.uuid,
    name: c.name ?? names?.get(c.uuid) ?? c.uuid,
    nodes: c.hosts?.length ?? 0,
    status: view.key,
    label: view.label,
    flux: short(c.flux?.version ?? state?.current?.flux) ?? '-',
    k3s: k3s_text(c.hosts),
    stale,
    segments: segments(state),
    path: path_text(c, now),
    ring: s.ring,
    mode: MODE[s.mode].label,
    window: window_text(s.window),
    rank: rank(state),
    group: group_of(state),
    manage: c.manage === true,
  }
}

/** The estate's rows in the attention order, then by name. */
export function estate_rows (clusters = [], names, now = new Date()) {
  return (clusters ?? []).map(c => row_of(c, names, now))
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
}

/** The clusters that need a person, in the attention order. */
export function attention_list (clusters = [], names, now = new Date()) {
  return (clusters ?? [])
    .filter(c => group_of(c.state) === 'attention')
    .map(c => ({
      cluster: c,
      uuid: c.uuid,
      name: c.name ?? names?.get(c.uuid) ?? c.uuid,
      view: status_view(c.state, { reason: true }),
      rank: rank(c.state),
      meta: [settings_view(c.settings).ring, MODE[settings_view(c.settings).mode].label,
        plural(c.hosts?.length ?? 0, 'node')].join(' · '),
      ...attention_of(c, now),
    }))
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
}

/** The counts on the filter tabs. */
export function counts (rows = []) {
  const n = g => rows.filter(r => r.group === g).length
  return { all: rows.length, attention: n('attention'), progress: n('progress'), 'on-pin': n('on-pin'), reported: n('reported') }
}

/** The red count on the menu: clusters blocked. */
export const blocked_count = clusters =>
  (clusters ?? []).filter(c => status_of(c.state) === 'blocked').length

/** When the most recent edge report arrived, or null. */
export function last_report (clusters = []) {
  const times = (clusters ?? []).map(c => date_of(c.reported)).filter(Boolean)
  return times.length ? new Date(Math.max(...times)) : null
}

/* ---------- the release check and the central cluster ---------- */

export const RELEASE_STATUS = {
  'not-ready': { label: 'Not ready', icon: 'circle-xmark', colour: 'text-red-500' },
  ready: { label: 'Ready', icon: 'circle-check', colour: 'text-green-600' },
  newest: { label: 'Newest', icon: 'circle-check', colour: 'text-green-600' },
  unreachable: { label: 'Unknown', icon: 'circle-question', colour: 'text-slate-400' },
}

const CHECK_ORDER = ['edges-on-pin', 'no-stuck-steps', 'flux-migrated', 'central-kubernetes']

/** A readiness check's name. */
export function check_label (id, newest) {
  return {
    'edges-on-pin': 'Every edge cluster on the current pin',
    'no-stuck-steps': 'No step stuck or held',
    'flux-migrated': 'Flux stored API versions migrated',
    'central-kubernetes': `Central Kubernetes inside the ${newest ?? 'next'} range`,
  }[id] ?? id
}

/** The release check: { state, ... } where state is unreachable,
 * newest, ready or not-ready. */
export function release_view (release) {
  const running = release?.running ?? null
  if (!release?.newest) {
    return { state: 'unreachable', running, error: release?.error ?? null, checked: release?.checked ?? null, checks: [] }
  }
  const newest = release.newest
  if (newest === running || compare_versions(newest, running) <= 0)
    return { state: 'newest', running, newest, checked: release.checked ?? null, checks: [] }
  const checks = [...(release.checks ?? [])]
    .sort((a, b) => {
      const ia = CHECK_ORDER.indexOf(a.id), ib = CHECK_ORDER.indexOf(b.id)
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
    .map(c => ({ id: c.id, ok: c.ok === true, label: check_label(c.id, newest), detail: c.detail ?? null }))
  return {
    state: checks.length && checks.every(c => c.ok) ? 'ready' : 'not-ready',
    running, newest, checks,
    checked: release.checked ?? null,
    next: release.next ?? null,
    change: release.change ?? null,
  }
}

/** The change that upgrades central ACS: { how, text }, or null when
 * the Cluster Manager couldn't tell how ACS was installed. */
export function change_text (change) {
  if (change?.kind === 'flux') {
    return {
      how: `ACS was installed with the Flux HelmRelease ${change.namespace ? `${change.namespace}/` : ''}${change.name}.`,
      text: [
        'spec:',
        '  chart:',
        '    spec:',
        `      version: "${change.to}"${change.from ? `   # was "${change.from}"` : ''}`,
      ].join('\n'),
    }
  }
  if (change?.kind === 'helm') {
    return {
      how: 'ACS was installed with helm. Run this with the values file you installed with.',
      text: [
        `helm upgrade ${change.release} \\`,
        `  ${change.chart} \\`,
        ...(change.namespace ? [`  --namespace ${change.namespace} \\`] : []),
        `  --version ${change.to} \\`,
        '  --values values.yaml',
      ].join('\n'),
    }
  }
  return null
}

/** The central cluster card. */
export function central_view (central) {
  const k = central?.kubernetes
  const dist = k?.distribution
  return {
    version: k?.version ? `Kubernetes ${short(k.version)}` : 'Kubernetes version unknown',
    distribution: dist ? (DISTRIBUTIONS[String(dist).toLowerCase()] ?? dist) : null,
    flux: central?.flux?.installed === false ? 'No Flux'
      : central?.flux?.version ? `Flux ${short(central.flux.version)}` : null,
    warnings: central?.warnings ?? [],
  }
}
