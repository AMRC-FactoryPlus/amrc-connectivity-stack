/*
 * ACS Edge Agent
 * Edge Agent demo: the Cell 4 plant model
 * Copyright 2026 University of Sheffield
 *
 * Every value the demo mocks serve is a pure function of epoch
 * milliseconds, plus a table of events the presenter injects. The
 * robot controller and the robot's motion stream therefore follow one
 * curve, the meter follows the spindle and the heater, and a pod
 * restart picks up where the old pod left off.
 *
 * The cell cycle is 120 s and the oven batch 600 s, both aligned to
 * the epoch:
 *
 *   cycle 0 to 90 s     M1 cuts (mode 20), spindle up to 8000 rpm in 2 s
 *   cycle 90 s          one part made, Cycle_Complete true from 90 to 92 s
 *   cycle 90 to 120 s   M1 idle (mode 10)
 *   cycle 92 to 118 s   the robot moves; the gripper closes at 96 and
 *                       108 s and opens at 104 and 114 s
 *
 *   batch 0 to 180 s    heating from 25 to 180 °C
 *   batch 180 to 420 s  soaking at 180 ± 1.5 °C
 *   batch 420 to 540 s  cooling to 60 °C
 *   batch 540 to 600 s  door open, idle
 *
 * The meter's energy is the closed-form integral of its power, and
 * neither depends on the event table, so a checker in another process
 * can work out every meter reading with `meter_sample(t)`.
 */

export const CYCLE_MS = 120_000;
export const BATCH_MS = 600_000;
export const METER_MS = 5_000;

/* The meter's zero, 2026-01-01T00:00:00Z. It is a whole number of
 * cycles and batches after the epoch. */
export const ORIGIN = Date.UTC(2026, 0, 1);

/* The robot moves from cycle second 92 to 118. */
export const MOVE_FROM_S = 92;
export const MOVE_TO_S = 118;

/* M1's program number. */
export const PROGRAM = 1042;

/* The oven's setpoint. */
export const SETPOINT_C = 180;

/* The amplitude and period of J6's wrist ripple, which only the 20 Hz
 * stream shows: it is 0 on every whole second, where the controller
 * is read. */
export const RIPPLE_RAD = 0.05;
export const RIPPLE_MS = 500;

/* The events the presenter can inject through `POST /model`. */
export const EVENT_NAMES = ["cnc_alarm", "estop", "guard_open", "oven_fault"] as const;
export type EventName = typeof EVENT_NAMES[number];

/* One injected event, active from `start` (inclusive) to `end`
 * (exclusive), in epoch ms. */
export interface PlantEvent {
    event:  EventName,
    start:  number,
    end:    number,
}

export type Events = readonly PlantEvent[];

const NO_EVENTS: Events = [];

export function is_event_name (name: any): name is EventName {
    return (EVENT_NAMES as readonly string[]).includes(name);
}

/* The event of this name active at t, if any. */
export function active (events: Events, name: EventName, t: number) {
    return events.find(e => e.event == name && e.start <= t && t < e.end);
}

function mod (a: number, n: number) {
    return ((a % n) + n) % n;
}

function clamp (x: number, lo: number, hi: number) {
    return Math.min(hi, Math.max(lo, x));
}

function round (x: number, places: number) {
    const k = 10 ** places;
    return Math.round(x * k) / k;
}

/* An S curve from 0 to 1 as p goes from 0 to 1, flat at both ends. */
function ease (p: number) {
    return (1 - Math.cos(Math.PI * p)) / 2;
}

function sine (t: number, period: number) {
    return Math.sin(2 * Math.PI * mod(t, period) / period);
}

function hash32 (x: number) {
    x |= 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
}

/* Noise in [-1, 1] for an integer step n, the same in every process.
 * `key` picks an independent stream. */
export function noise (key: number, n: number) {
    const lo = mod(n, 2 ** 32);
    const hi = Math.floor(n / 2 ** 32);
    const h = hash32(hash32(lo ^ Math.imul(key, 0x9e3779b9)) ^ hi);
    return h / 2 ** 31 - 1;
}

/* The noise streams. */
const Key = { Load: 1, Rpm: 2, Vib: 3, Pm: 4, Co2: 5, Zone: 6 };

/* Seconds into the cell cycle and the oven batch. */
export function cycle_s (t: number) {
    return mod(t, CYCLE_MS) / 1000;
}

export function batch_s (t: number) {
    return mod(t, BATCH_MS) / 1000;
}

/* The robot */

/* Waypoints in cycle seconds, the pose at each, and the peak TCP speed
 * (m/s) on the way to the next. Home, pick from M1, place in the oven
 * rack, pick again, place on the outfeed, home. Each joint differs
 * between neighbouring poses, so every joint changes on every second
 * of the move. */
const WAYPOINT_S = [92, 96, 104, 108, 114, 118];
const HOME = [0, -1.2, 1.6, 0, 0.9, 0];
const POSES = [
    HOME,
    [1.35, -0.6, 1.1, 0.4, 1.3, 2.2],
    [-1.1, -0.4, 0.8, -0.5, 1.0, -1.8],
    [1.3, -0.55, 1.15, 0.35, 1.25, 2.4],
    [-2.1, -0.8, 1.4, -0.2, 0.7, -2.6],
    HOME,
];
const PEAK_SPEED = [1.0, 1.2, 0.9, 1.1, 0.8];

export function robot_moving (t: number) {
    const u = cycle_s(t);
    return u >= MOVE_FROM_S && u < MOVE_TO_S;
}

/* The segment of the move at t, and how far along it (0 to 1). */
function segment (t: number) {
    const u = cycle_s(t);
    for (let i = 0; i < WAYPOINT_S.length - 1; i++) {
        const a = WAYPOINT_S[i], b = WAYPOINT_S[i + 1];
        if (u >= a && u < b) return { i, p: (u - a) / (b - a) };
    }
}

/* The six joint angles in rad, with no ripple. */
export function joints_smooth (t: number): number[] {
    const s = segment(t);
    if (!s) return [...HOME];
    const from = POSES[s.i], to = POSES[s.i + 1];
    const k = ease(s.p);
    return from.map((a, n) => a + (to[n] - a) * k);
}

export function gripper_closed (t: number) {
    const u = cycle_s(t);
    return (u >= 96 && u < 104) || (u >= 108 && u < 114);
}

/* J6's wrist ripple at t, 0 while the robot is still. */
export function j6_ripple (t: number) {
    return robot_moving(t) ? RIPPLE_RAD * sine(t, RIPPLE_MS) : 0;
}

export interface Robot {
    joints:     number[],
    gripper:    boolean,
    /* Bit 0 running, bit 1 homed, bit 3 fault, bits 8 to 11 program 3. */
    status:     number,
    /* TCP speed in m/s. */
    tcp_speed:  number,
    moving:     boolean,
}

/* The robot as its controller reports it. An e-stop halts it where it
 * was when the e-stop started, clears the running bit and sets the
 * fault bit, and it carries on along the curve once the e-stop ends. */
export function robot (t: number, events: Events = NO_EVENTS): Robot {
    const stop = active(events, "estop", t);
    const at = stop ? stop.start : t;
    const moving = !stop && robot_moving(t);
    const s = moving ? segment(t) : undefined;
    return {
        joints:     joints_smooth(at),
        gripper:    gripper_closed(at),
        status:     0x0302 | (moving ? 0x01 : 0) | (stop ? 0x08 : 0),
        tcp_speed:  s ? round(PEAK_SPEED[s.i] * Math.sin(Math.PI * s.p), 4) : 0,
        moving,
    };
}

export interface StreamSample {
    q:          number[],
    gripper:    boolean,
    timestamp:  number,
}

/* One sample of the 20 Hz motion stream: the controller's curve with
 * the wrist ripple on J6. */
export function stream_sample (t: number, events: Events = NO_EVENTS): StreamSample {
    const r = robot(t, events);
    const q = [...r.joints];
    if (r.moving) q[5] += j6_ripple(t);
    return { q, gripper: r.gripper, timestamp: t };
}

/* M1, the machining centre */

/* Spindle speed as a fraction of 8000 rpm, by cycle second. */
function spindle_frac (u: number) {
    if (u < 2) return u / 2;
    if (u < 88) return 1;
    if (u < 90) return (90 - u) / 2;
    return 0;
}

/* The k of the Cycle_Complete pulse that starts at k × 120 s + 90 s. */
function pulse_index (t: number) {
    return Math.floor((t - 90_000) / CYCLE_MS);
}

function pulse_start (k: number) {
    return k * CYCLE_MS + 90_000;
}

/* The pulses a `cnc_alarm` suppressed: those that start inside one. */
function suppressed (events: Events): Set<number> {
    const out = new Set<number>();
    for (const e of events) {
        if (e.event != "cnc_alarm") continue;
        for (let k = pulse_index(e.start - 1) + 1; pulse_start(k) < e.end; k++)
            out.add(k);
    }
    return out;
}

export interface Cnc {
    /* 10 idle, 20 in cycle, 40 alarm. */
    mode:           number,
    rpm:            number,
    load:           number,
    program:        number,
    parts:          number,
    cycle_complete: boolean,
}

/* M1 as its controller reports it. Parts are counted from ORIGIN.
 * A `cnc_alarm` holds mode 40 and suppresses any Cycle_Complete pulse
 * that starts inside it, and that part is never counted. The spindle
 * carries on along its curve during an alarm, so an alarm in the cut
 * shows high vibration at speed. */
export function cnc (t: number, events: Events = NO_EVENTS): Cnc {
    const u = cycle_s(t);
    const alarm = !!active(events, "cnc_alarm", t);
    const gone = suppressed(events);
    const k = pulse_index(t);
    let lost = 0;
    for (const j of gone) if (j <= k) lost++;
    const base_parts = k - pulse_index(ORIGIN);

    /* The load is held until 92 s, so the part count at 90 s is
     * read with the load of the cut that made it. */
    const load = u < 92
        ? clamp(55 + 9 * sine(t, 23_000) + 5 * sine(t, 7_100)
            + 1.5 * noise(Key.Load, Math.floor(t / 1000)), 40, 70)
        : 0;
    return {
        mode:           alarm ? 40 : u < 90 ? 20 : 10,
        rpm:            8000 * spindle_frac(u),
        load:           round(load, 2),
        program:        PROGRAM,
        parts:          base_parts - lost,
        cycle_complete: u >= 90 && u < 92 && !gone.has(k),
    };
}

export interface Sensors {
    rpm:        number,
    vib_rms:    number,
    temp_c:     number,
    timestamp:  number,
}

/* M1's retrofit sensor kit: a tachometer, vibration and spindle
 * temperature. */
export function m1_sensors (t: number, events: Events = NO_EVENTS): Sensors {
    const c = cnc(t, events);
    const step = Math.floor(t / 500);
    const rpm = c.rpm > 0 ? Math.max(0, c.rpm + 3 * noise(Key.Rpm, step)) : 0;
    const vib = c.mode == 40 ? 5.5 + 0.1 * noise(Key.Vib, step)
        : c.rpm > 0 ? 2.5 + 0.5 * noise(Key.Vib, step)
        : 0.8 + 0.05 * noise(Key.Vib, step);
    const temp = 33 + 3.5 * sine(t, 2_400_000) + 1.0 * sine(t, CYCLE_MS);
    return {
        rpm:        round(rpm, 1),
        vib_rms:    round(vib, 3),
        temp_c:     round(temp, 2),
        timestamp:  t,
    };
}

/* The safety PLC */

export interface Plc {
    guard_closed:   boolean,
    estop_ok:       boolean,
    curtain_clear:  boolean,
    /* Bit 0 green, bit 1 amber, bit 2 red. */
    stack:          number,
}

/* Stack light green while M1 cuts, amber while it is idle, red during
 * a CNC alarm or an e-stop. */
export function plc (t: number, events: Events = NO_EVENTS): Plc {
    const estop = !!active(events, "estop", t);
    const alarm = !!active(events, "cnc_alarm", t);
    return {
        guard_closed:   !active(events, "guard_open", t),
        estop_ok:       !estop,
        curtain_clear:  true,
        stack:          estop || alarm ? 4 : cycle_s(t) < 90 ? 1 : 2,
    };
}

/* The oven */

export interface Oven {
    /* Zones 1 to 3 in °C. */
    zones:      number[],
    setpoint_c: number,
    door_open:  boolean,
    /* 0 idle, 1 heating, 2 soaking, 3 cooling, 9 fault. */
    state_code: number,
}

/* Zone 2's temperature and how far zones 1 and 3 sit either side of
 * it, by batch second. */
function oven_curve (b: number) {
    if (b < 180) return {
        z2: 25 + 155 * ease(b / 180),
        off: 2 + 6 * Math.sin(Math.PI * b / 180),
        code: 1,
    };
    if (b < 420) return {
        z2: SETPOINT_C + 1.5 * Math.sin(2 * Math.PI * (b - 180) / 60),
        off: 2,
        code: 2,
    };
    if (b < 540) return {
        z2: 60 + 120 * (1 - ease((b - 420) / 120)),
        off: 2 + 3 * Math.sin(Math.PI * (b - 420) / 120),
        code: 3,
    };
    return {
        z2: 25 + 35 * (1 - ease((b - 540) / 60)),
        off: 2,
        code: 0,
    };
}

export function oven (t: number, events: Events = NO_EVENTS): Oven {
    const b = batch_s(t);
    const { z2, off, code } = oven_curve(b);
    const step = Math.floor(t / 1000);
    const z = [z2 - off, z2, z2 + off]
        .map((v, n) => round(v + 0.1 * noise(Key.Zone + 16 * n, step), 2));
    return {
        zones:      z,
        setpoint_c: SETPOINT_C,
        door_open:  b >= 540,
        state_code: active(events, "oven_fault", t) ? 9 : code,
    };
}

/* The hall */

export interface Climate {
    temp_c: number,
    rh_pct: number,
}

export interface Air {
    pm2_5:      number,
    co2_ppm:    number,
}

export function hall_climate (t: number): Climate {
    const day = sine(t, 3_180_000);
    return {
        temp_c: round(21 + 1.6 * day + 0.3 * sine(t, 420_000), 2),
        rh_pct: round(47.5 - 5 * day + 2 * sine(t, 660_000), 2),
    };
}

/* PM2.5 rises to about 40 for the 60 s after each oven door opening,
 * the last minute of each batch. */
export function hall_air (t: number): Air {
    const step = Math.floor(t / 10_000);
    const pm = 9 + 2.5 * sine(t, 1_020_000) + 0.4 * noise(Key.Pm, step);
    const spike = batch_s(t) >= 540 ? 31 : 0;
    return {
        pm2_5:      round(pm + spike, 2),
        co2_ppm:    round(575 + 110 * sine(t, 5_820_000) + 10 * noise(Key.Co2, step), 1),
    };
}

/* The cell supply meter */

const BASE_W = 1500;
const ROBOT_W = 1500;
const HEAT_W = 9000;
const SOAK_W = 3000;
/* Spindle power at full speed is CUT_W plus a ripple of CUT_RIPPLE_W
 * with period CUT_PERIOD_S, up to 7 kW. */
const CUT_W = 5500;
const CUT_RIPPLE_W = 1500;
const CUT_PERIOD_S = 15;
/* The meter's noise: amplitude in W and period in ms. Within ±20 W. */
const NOISE: [number, number][] = [[12, 7300], [8, 2900]];

const CUT_OMEGA = 2 * Math.PI / CUT_PERIOD_S;

/* The spindle's speed fraction as straight pieces over cycle seconds,
 * f(u) = c0 + c1 u on [a, b). */
const SPINDLE_PIECES = [
    { a: 0, b: 2, c0: 0, c1: 0.5 },
    { a: 2, b: 88, c0: 1, c1: 0 },
    { a: 88, b: 90, c0: 45, c1: -0.5 },
];

/* ∫ from a to b of (c0 + c1 s)(K + A sin ωs) ds. */
function lin_sin_int (a: number, b: number, c0: number, c1: number,
    K: number, A: number, w: number)
{
    const F = (s: number) =>
        K * (c0 * s + c1 * s * s / 2)
        + A * (-(c0 + c1 * s) * Math.cos(w * s) / w + c1 * Math.sin(w * s) / (w * w));
    return F(b) - F(a);
}

/* Spindle energy in J from the start of the cycle to cycle second u. */
function spindle_j (u: number) {
    let sum = 0;
    for (const p of SPINDLE_PIECES) {
        if (u <= p.a) break;
        sum += lin_sin_int(p.a, Math.min(p.b, u), p.c0, p.c1, CUT_W, CUT_RIPPLE_W, CUT_OMEGA);
    }
    return sum;
}

function robot_j (u: number) {
    return ROBOT_W * clamp(u - MOVE_FROM_S, 0, MOVE_TO_S - MOVE_FROM_S);
}

function heater_j (b: number) {
    return HEAT_W * Math.min(b, 180) + SOAK_W * clamp(b - 180, 0, 240);
}

const CYCLE_J = spindle_j(CYCLE_MS / 1000) + robot_j(CYCLE_MS / 1000);
const BATCH_J = heater_j(BATCH_MS / 1000);

/* The cell's power in W at t. It ignores the event table, so the
 * meter reads the same in every process. */
export function power_w (t: number) {
    const u = cycle_s(t);
    const b = batch_s(t);
    const spindle = spindle_frac(u) * (CUT_W + CUT_RIPPLE_W * Math.sin(CUT_OMEGA * u));
    const robot = u >= MOVE_FROM_S && u < MOVE_TO_S ? ROBOT_W : 0;
    const heater = b < 180 ? HEAT_W : b < 420 ? SOAK_W : 0;
    const tau = t - ORIGIN;
    const n = NOISE.reduce((s, [A, P]) => s + A * sine(tau, P), 0);
    return BASE_W + spindle + robot + heater + n;
}

/* The energy in Wh imported since ORIGIN: the closed-form integral of
 * `power_w`. */
export function energy_wh (t: number) {
    const tau = t - ORIGIN;
    const cycles = Math.floor(tau / CYCLE_MS);
    const batches = Math.floor(tau / BATCH_MS);
    const u = mod(tau, CYCLE_MS) / 1000;
    const b = mod(tau, BATCH_MS) / 1000;
    const n = NOISE.reduce((s, [A, P]) =>
        s + A * (P / 1000) / (2 * Math.PI) * (1 - Math.cos(2 * Math.PI * mod(tau, P) / P)), 0);
    const joules = BASE_W * tau / 1000
        + cycles * CYCLE_J + spindle_j(u) + robot_j(u)
        + batches * BATCH_J + heater_j(b)
        + n;
    return joules / 3600;
}

export interface MeterSample {
    p_w:        number,
    e_wh:       number,
    v_l1:       number,
    i_l1:       number,
    pf:         number,
    timestamp:  number,
}

/* The meter's reading at t. The mock publishes one on every 5 s
 * boundary, with t that boundary. */
export function meter_sample (t: number): MeterSample {
    const p = power_w(t);
    const frac = spindle_frac(cycle_s(t));
    const v = 230 + 1.5 * sine(t, 1_740_000) - p / 20_000;
    const pf = 0.96 - 0.08 * frac + 0.005 * sine(t, 610_000);
    return {
        p_w:        round(p, 1),
        e_wh:       round(energy_wh(t), 3),
        v_l1:       round(v, 2),
        i_l1:       round(p / (3 * v * pf), 2),
        pf:         round(pf, 3),
        timestamp:  t,
    };
}

/* Everything at once, for `GET /model`. */
export function snapshot (t: number, events: Events = NO_EVENTS) {
    return {
        t,
        cycle_s:    cycle_s(t),
        batch_s:    batch_s(t),
        robot:      robot(t, events),
        cnc:        cnc(t, events),
        m1_sensors: m1_sensors(t, events),
        plc:        plc(t, events),
        oven:       oven(t, events),
        climate:    hall_climate(t),
        air:        hall_air(t),
        meter:      meter_sample(t),
        events:     events.filter(e => e.start <= t && t < e.end),
    };
}
