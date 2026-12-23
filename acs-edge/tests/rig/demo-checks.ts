/*
 * ACS Edge Agent
 * Showcase demo: the walkthrough's checks, as judges of what was recorded
 * Copyright 2026 University of Sheffield
 *
 * demo-run.ts records the demo nodes' Sparkplug output and samples the
 * Directory, ConfigDB, i3X and the mocks' control API, then hands it
 * all here. Each judge takes that record and the step's moments and
 * says, for each thing the step must show, pass, fail or wait. Wait
 * means "not seen yet, and there is still time", so the runner polls
 * until every item passes and turns a wait into a failure only at its
 * time limit. A judge never fails an item that could still pass.
 *
 * The step ids and what each checks follow section 4 of the demo
 * design. Times on the checker's clock (when a message arrived, when an
 * action was taken) are `at`. Times on the Edge Agent's clock (a
 * metric's Sparkplug timestamp) are `ts`. Both are milliseconds.
 */

import Long from "long";
import * as sparkplug from "sparkplug-payload";

import { engine_options, replay } from "@amrc-factoryplus/derived-metrics";

import { uuid_v5 } from "./acs.js";
import type { Cell4 } from "./demo/cell4.js";
import * as model from "./demo/model.js";

const SpB = sparkplug.get("spBv1.0")!;

export const CELL = "Demo_Cell4_Edge";
export const UTILITIES = "Demo_Utilities_Edge";
export const NODES = [CELL, UTILITIES];

export const ROBOT = "Robot_R1";
export const CNC = "CNC_M1";
export const OVEN = "Oven_H1";
export const SAFETY = "Safety_PLC";
export const ENERGY = "Energy_Cell4";
export const HALL = "Hall_Environment";
export const DEVICES = [ROBOT, CNC, OVEN, SAFETY, ENERGY, HALL];
export const CELL_DEVICES = [ROBOT, CNC, OVEN, SAFETY];

/* Alert types from acs-service-setup: a device connection down, and a
 * preferred source fault. */
export const CONNECTION_ALERT = "5cdbe46b-b955-425c-89aa-d557003c5978";
export const PREFERRED_ALERT = "8d758a85-0795-45fc-a4ff-143d44db7a71";
/* The permission `reset-faults` needs on each demo node. */
export const RELOAD_PERMISSION = "6335f100-e68e-4e4d-b46d-85b42f85a036";

/* The namespace acs-i3x makes an element id in, from its parent's id
 * and its name (acs-i3x/lib/object-tree.ts). */
export const I3X_NAMESPACE = "11ad7b32-1d32-4c4a-b0c9-fa049208939a";

const alert_of = (conn: string) => `Alerts/Connection/${conn}/Active`;
const in_use_of = (conn: string) => `Preferred_Source/${conn}/In_Use`;
const fault_of = (conn: string) => `Preferred_Source/${conn}/Fault`;

const PLC_ACTIVE = alert_of("Cell4-PLC");
const R1_ACTIVE = alert_of("R1-Controller");
const SENSORS_ACTIVE = alert_of("M1-Sensors");
const STREAM_IN_USE = in_use_of("R1-Stream");
const STREAM_FAULT = fault_of("R1-Stream");
const SENSORS_IN_USE = in_use_of("M1-Sensors");
const GUARD = "Cell/Guard_Closed";
const JOINTS = [1, 2, 3, 4, 5, 6].map(n => `Axes/${n}/Position_rad`);
const DEGREES = [1, 2, 3, 4, 5, 6].map(n => `Axes/${n}/Position_deg`);
const DEG_PER_RAD = 57.29577951308232;

export const PARTS_10MIN = `${CNC}/Production/Parts_10min`;
export const DEW = "Climate/Dew_Point_C";
export const CO2 = "Air/CO2_ppm";

const ENERGY_WINDOWS = {
    mean:       "Power/Mean_1min_kW",
    peak:       "Power/Peak_1min_kW",
    demand:     "Power/Demand_1min_kW",
    readings:   "Meter/Readings_1min",
};

/* Sparkplug, decoded */

export type Kind = "NBIRTH" | "NDEATH" | "DBIRTH" | "DDEATH" | "DDATA" | "NDATA";

/* One metric of a message: its JavaScript value (Longs as numbers),
 * its timestamp, and its properties by name. */
export interface Value {
    name:   string,
    value:  any,
    ts:     number,
    props:  Record<string, any>,
}

export interface Msg {
    kind:       Kind,
    node:       string,
    device?:    string,
    at:         number,
    metrics:    Value[],
}

/* A message as it came off the broker. */
export interface Raw {
    kind:       Kind,
    node:       string,
    device?:    string,
    at:         number,
    bytes:      Uint8Array,
}

function plain (v: any): any {
    if (v === undefined) return null;
    if (Long.isLong(v)) return (v as Long).toNumber();
    if (typeof v == "bigint") return Number(v);
    if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
    return v;
}

/* A Sparkplug timestamp in milliseconds. ACS Edge Agents send
 * nanoseconds where Sparkplug says milliseconds, so a timestamp of
 * 10^15 or more is nanoseconds, as js-service-client and acs-ingest
 * read it. A Long is converted through BigInt so the nanoseconds are
 * not rounded first. */
export function ts_ms (v: any): number {
    if (v === undefined || v === null) return v;
    const n = Long.isLong(v) ? BigInt((v as Long).toString())
        : typeof v == "bigint" ? v : BigInt(Math.trunc(Number(v)));
    return Number(n >= 1_000_000_000_000_000n ? n / 1_000_000n : n);
}

/* Turns raw messages into Msgs, one at a time, keeping each device's
 * aliases from its latest birth, so DDATA metrics get their names. */
export class Decoder {
    aliases = new Map<string, Map<string, string>>()

    add (raw: Raw): Msg {
        const payload: any = SpB.decodePayload(raw.bytes);
        const key = `${raw.node}/${raw.device ?? ""}`;
        const birth = raw.kind == "NBIRTH" || raw.kind == "DBIRTH";
        if (raw.kind == "NBIRTH")
            for (const k of [...this.aliases.keys()])
                if (k.startsWith(`${raw.node}/`)) this.aliases.delete(k);
        const map = birth ? new Map<string, string>() : this.aliases.get(key);
        if (birth) this.aliases.set(key, map!);
        const ts0 = payload.timestamp == null ? raw.at : ts_ms(payload.timestamp);

        const metrics: Value[] = (payload.metrics ?? []).map((m: any) => {
            const alias = m.alias == null ? undefined : String(plain(m.alias));
            if (birth && alias !== undefined && m.name) map!.set(alias, m.name);
            const name = m.name || (alias !== undefined ? map?.get(alias) : undefined)
                || `(alias ${alias})`;
            const props: Record<string, any> = {};
            for (const [k, p] of Object.entries(m.properties ?? {}))
                props[k] = plain((p as any)?.value);
            return {
                name,
                value:  m.isNull ? null : plain(m.value),
                ts:     m.timestamp == null ? ts0 : ts_ms(m.timestamp),
                props,
            };
        });
        return { kind: raw.kind, node: raw.node, device: raw.device, at: raw.at, metrics };
    }
}

export function to_msgs (raws: Raw[]): Msg[] {
    const d = new Decoder();
    return raws.map(r => d.add(r));
}

/* An i3X element id: from the device's own UUID, one v5 UUID per
 * path segment, as acs-i3x makes them for metrics with no
 * Instance_UUID of their own. */
export function element_id (device_uuid: string, path: string): string {
    let id = device_uuid;
    for (const seg of path.split("/")) id = uuid_v5(`${id}:${seg}`, I3X_NAMESPACE);
    return id;
}

/* What the checks read */

export interface Observed {
    msgs:           Msg[],
    /* Directory samples: whether each device was online. */
    online?:        { at: number, device: string, online: boolean }[],
    /* Active alerts of a type, by device name. */
    alerts?:        { at: number, type: string, devices: string[] }[],
    /* The mocks' `delivered` counts. */
    status?:        { at: number, id: string, delivered: number }[],
    /* Edge Agent configs, Device Information and deployments, by name. */
    configs?:       { at: number, node: string, config: any }[],
    infos?:         { at: number, device: string, info: any }[],
    deployments?:   { at: number, node: string, deployment: any }[],
    /* i3X history by "<device>/<metric>". */
    history?:       Record<string, { ts: number, value: any }[]>,
    /* i3X's newest Good value and the history count of each device. */
    i3x?:           Record<string, { newest?: number, history: number }>,
    /* UNS messages per device. */
    uns?:           Record<string, number>,
    /* Whether the checker may reload each node. */
    grants?:        Record<string, boolean>,
    /* The plant model's events. */
    events?:        { event: string, start: number, end: number }[],
}

export interface Ctx {
    now:    number,
    /* The step's moments on the checker's clock. */
    t:      Record<string, number | undefined>,
    /* Connection UUIDs by name. */
    conn:   Record<string, string>,
    spec:   Cell4,
}

export type State = "pass" | "fail" | "wait" | "skip";

export interface Item {
    name:   string,
    state:  State,
    detail: string,
}

export interface Verdict {
    id:     string,
    state:  State,
    items:  Item[],
}

export type Judge = (o: Observed, c: Ctx) => Item[];

const ok = (name: string, detail: string): Item => ({ name, state: "pass", detail });
const bad = (name: string, detail: string): Item => ({ name, state: "fail", detail });
const wait = (name: string, detail: string): Item => ({ name, state: "wait", detail });
const skip = (name: string, detail: string): Item => ({ name, state: "skip", detail });

/* The step's state: fail if an item failed, wait if one waits. */
export function verdict (id: string, items: Item[]): Verdict {
    const state = items.some(i => i.state == "fail") ? "fail"
        : items.some(i => i.state == "wait") ? "wait" : "pass";
    return { id, state, items };
}

/* At the time limit, an item still waiting has failed. */
export function time_up (v: Verdict): Verdict {
    const items = v.items.map(i => i.state == "wait"
        ? { ...i, state: "fail" as State, detail: `not seen in time: ${i.detail}` } : i);
    return verdict(v.id, items);
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const need = (t: number | undefined, name: string) => {
    if (t === undefined) throw new Error(`the step has no time ${name}`);
    return t;
};

/* An item for something that must happen within `ms` of `from`. */
function by_time (name: string, what: string, found: number | undefined,
    from: number, ms: number, now: number): Item
{
    if (found !== undefined)
        return found <= from + ms
            ? ok(name, `${what} after ${secs(found - from)}`)
            : bad(name, `${what} only after ${secs(found - from)}, later than ${secs(ms)}`);
    return now > from + ms
        ? bad(name, `no ${what} within ${secs(ms)}`)
        : wait(name, `waiting for ${what}`);
}

/* An item for something that must not happen before `until`. */
function none_by (name: string, what: string, found: number | undefined,
    from: number, until: number, now: number): Item
{
    if (found !== undefined) return bad(name, `${what} ${secs(found - from)} in`);
    return now < until ? wait(name, `watching for ${what}`)
        : ok(name, `no ${what.replace(/^an? /, "")}`);
}

export interface Point {
    at:     number,
    ts:     number,
    value:  any,
    kind:   Kind,
    props:  Record<string, any>,
}

/* A device metric's values from its births and DDATA, in order. */
export function points (o: Observed, device: string, metric: string,
    from = -Infinity, to = Infinity): Point[]
{
    const out: Point[] = [];
    for (const m of o.msgs) {
        if (m.device != device || m.at < from || m.at > to) continue;
        if (m.kind != "DBIRTH" && m.kind != "DDATA") continue;
        for (const v of m.metrics)
            if (v.name == metric)
                out.push({ at: m.at, ts: v.ts, value: v.value, kind: m.kind, props: v.props });
    }
    return out;
}

const data = (o: Observed, device: string, metric: string, from = -Infinity, to = Infinity) =>
    points(o, device, metric, from, to).filter(p => p.kind == "DDATA");
const valued = (ps: Point[]) => ps.filter(p => p.value !== null);

function msgs (o: Observed, kind: Kind, who?: string, from = -Infinity, to = Infinity) {
    return o.msgs.filter(m => m.kind == kind && m.at >= from && m.at <= to
        && (who === undefined || (kind.startsWith("N") ? m.node == who : m.device == who)));
}

const first = <T>(l: T[]) => l[0];
const last = <T>(l: T[]) => l[l.length - 1];
const value_in = (m: Msg | undefined, name: string) => m?.metrics.find(v => v.name == name);
const is_null = (m: Msg | undefined, name: string) => {
    const v = value_in(m, name);
    return v !== undefined && v.value === null;
};

/* The latest value with a timestamp at or before ts. */
function value_at (ps: Point[], ts: number) {
    let best: Point | undefined;
    for (const p of ps)
        if (p.value !== null && p.ts <= ts && (!best || p.ts >= best.ts)) best = p;
    return best?.value;
}

/* The latest value that arrived at or before at. */
function state_at (ps: Point[], at: number) {
    let best: Point | undefined;
    for (const p of ps) if (p.at <= at) best = p;
    return best?.value;
}

/* A device's read metrics, from cell4.json: not derived and not
 * static. */
const read_metrics = (c: Ctx, device: string) =>
    Object.entries(c.spec.devices.find(d => d.name == device)?.metrics ?? {})
        .filter(([, m]) => m.Derived === undefined && m.Value === undefined)
        .map(([p]) => p);

/* A read metric's deadband from cell4.json, or 0. The rule engine is
 * given every reading, but a reading inside the deadband is not
 * published, so a rule's result can differ from one worked out from the
 * published inputs by up to the deadband of each input. */
const deadband = (c: Ctx, device: string, metric: string) =>
    c.spec.devices.find(d => d.name == device)?.metrics[metric]?.Deadband ?? 0;

/* The latest sample of a device in a sample list. */
function latest<T extends { at: number }> (list: T[] | undefined, pred: (x: T) => boolean) {
    return last((list ?? []).filter(pred));
}

/* 0. Baseline */

export function judge_baseline (o: Observed, c: Ctx): Item[] {
    const items: Item[] = [];
    for (const node of NODES) {
        const b = last(msgs(o, "NBIRTH", node));
        const name = `${node} born`;
        if (!b) {
            items.push(wait(name, "no NBIRTH yet"));
            continue;
        }
        const want: Record<string, number> = { Config_Format: 2, Derived_Metrics: 1, Preferred_Sources: 1 };
        const wrong = Object.entries(want).filter(([k, v]) => value_in(b, k)?.value !== v)
            .map(([k]) => `${k} is ${value_in(b, k)?.value ?? "absent"}`);
        items.push(wrong.length ? bad(name, wrong.join(", "))
            : ok(name, "NBIRTH with Config_Format 2, Derived_Metrics 1 and Preferred_Sources 1"));
    }

    const all = (name: string, what: string, pred: (d: string) => boolean): Item => {
        const missing = DEVICES.filter(d => !pred(d));
        return missing.length ? wait(name, `${what}: not yet for ${missing.join(", ")}`)
            : ok(name, `${what}: all ${DEVICES.length} devices`);
    };
    items.push(all("born", "a DBIRTH and values", d =>
        msgs(o, "DBIRTH", d).length > 0
        && read_metrics(c, d).some(m => valued(points(o, d, m)).length > 0)));
    items.push(all("directory", "online in the Directory", d =>
        latest(o.online, s => s.device == d)?.online === true));
    items.push(all("uns", "UNS messages", d => (o.uns?.[d] ?? 0) > 0));
    items.push(all("i3x", "a Good i3X value from the last 5 minutes", d =>
        (o.i3x?.[d]?.newest ?? 0) >= c.now - 300_000));
    items.push(all("historian", "history from the last 5 minutes", d =>
        (o.i3x?.[d]?.history ?? 0) > 0));

    const parts = (o.history?.[PARTS_10MIN] ?? []).filter(p => p.value !== null);
    items.push(parts.length ? ok("parts window", `${parts.length} Production/Parts_10min results in i3X`)
        : wait("parts window", "no Production/Parts_10min result in i3X yet"));

    for (const node of NODES) {
        const g = o.grants?.[node];
        items.push(g === undefined ? wait(`reload grant ${node}`, "not checked yet")
            : g ? ok(`reload grant ${node}`, "the checker may reload the node")
            : bad(`reload grant ${node}`,
                `grant the checker's account ReloadEdgeAgentConfig (${RELOAD_PERMISSION}) on ${node}`));
    }
    return items;
}

/* B. Multiple connections */

export function judge_b1 (o: Observed, c: Ctx): Item[] {
    const r = last(msgs(o, "DBIRTH", ROBOT));
    const s = last(msgs(o, "DBIRTH", SAFETY));
    if (!r || !s) return [wait("births", "waiting for a Robot_R1 and a Safety_PLC DBIRTH")];
    const items: Item[] = [];
    const via = (metric: string, conn: string) => {
        const got = value_in(r, metric)?.props.connection;
        items.push(got == c.conn[conn]
            ? ok(`${metric} via ${conn}`, "its connection property names the connection")
            : bad(`${metric} via ${conn}`, `its connection property is ${got ?? "absent"}`));
    };
    via(GUARD, "Cell4-PLC");
    via(JOINTS[0], "R1-Controller");
    const count = (conn: string) => r.metrics
        .filter(m => m.name.startsWith(`Alerts/Connection/${conn}/`)).length;
    const counts = { "R1-Controller": count("R1-Controller"), "Cell4-PLC": count("Cell4-PLC"),
        "R1-Stream": count("R1-Stream") };
    items.push(counts["R1-Controller"] == 4 && counts["Cell4-PLC"] == 4 && counts["R1-Stream"] == 0
        ? ok("Robot alerts", "4 alert metrics for R1-Controller and Cell4-PLC, none for R1-Stream")
        : bad("Robot alerts", `alert metrics: ${JSON.stringify(counts)}`));
    const conn_props = s.metrics.filter(m => m.props.connection !== undefined).map(m => m.name);
    const alerts = s.metrics.filter(m => m.name.startsWith("Alerts/")).map(m => m.name);
    items.push(!conn_props.length && !alerts.length
        ? ok("Safety_PLC on one connection", "no connection property and no alert metric")
        : bad("Safety_PLC on one connection",
            `connection property on ${conn_props.join(", ") || "none"}, alerts ${alerts.join(", ") || "none"}`));
    return items;
}

export function judge_b3 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const items: Item[] = [];
    items.push(by_time("Safety_PLC dies", "a Safety_PLC DDEATH",
        first(msgs(o, "DDEATH", SAFETY, start))?.at, start, 30_000, now));

    const both = first(msgs(o, "DDATA", ROBOT, start).filter(m =>
        is_null(m, GUARD) && value_in(m, PLC_ACTIVE)?.value === true));
    if (!both)
        items.push(now > end ? bad("Robot nulls", `no DDATA with ${GUARD} null and the alert true`)
            : wait("Robot nulls", `waiting for ${GUARD} null with the alert true`));
    else {
        const safe = first(points(o, ROBOT, "Safety/Cell_Safe", both.at - 1000, both.at + 1000)
            .filter(p => p.value === null));
        items.push(safe ? ok("Robot nulls", `${GUARD} null, the alert true and Cell_Safe null`)
            : now > both.at + 1000 ? bad("Robot nulls", "Safety/Cell_Safe was not null within 1 s")
            : wait("Robot nulls", "waiting for Safety/Cell_Safe null"));
    }
    items.push(none_by("Robot stays alive", "a Robot_R1 DDEATH",
        first(msgs(o, "DDEATH", ROBOT, start))?.at, start, end + 45_000, now));

    const listed = (o.alerts ?? []).some(a => a.type == CONNECTION_ALERT
        && a.at >= start && a.at <= end + 5000 && a.devices.includes(ROBOT));
    items.push(listed ? ok("alert listed", "the Directory listed Robot_R1's connection alert")
        : now > end + 5000 ? bad("alert listed", "the Directory never listed Robot_R1 under the connection alert type")
        : wait("alert listed", "waiting for the Directory to list the alert"));

    const raised = both?.at ?? start;
    const back = first(points(o, ROBOT, PLC_ACTIVE, raised + 1).filter(p => p.value === false));
    const guard_back = back && first(valued(points(o, ROBOT, GUARD, raised + 1)));
    const recovered = back && guard_back ? Math.max(back.at, guard_back.at) : undefined;
    const reborn = first(msgs(o, "DBIRTH", ROBOT, start, recovered ?? now));
    items.push(reborn ? bad("recovers", "Robot_R1 was reborn during the drop")
        : by_time("recovers", "the alert false and Guard_Closed back", recovered, end, 45_000, now));
    items.push(by_time("Safety_PLC reborn", "a Safety_PLC DBIRTH",
        first(msgs(o, "DBIRTH", SAFETY, end))?.at, end, 60_000, now));

    const hist = o.history?.[`${ROBOT}/${PLC_ACTIVE}`] ?? [];
    items.push(hist.some(h => h.value === true) && hist.some(h => h.value === false)
        ? ok("i3X history", "the alert's history holds true and false")
        : wait("i3X history", "the alert's history does not hold true and false yet"));
    return items;
}

export function judge_b4 (o: Observed, c: Ctx): Item[] {
    const plc_end = need(c.t.plc_end, "plc_end");
    const r1_start = need(c.t.r1_start, "r1_start"), r1_end = need(c.t.r1_end, "r1_end");
    const now = c.now;
    const items: Item[] = [];
    items.push(by_time("Robot dies", "a Robot_R1 DDEATH",
        first(msgs(o, "DDEATH", ROBOT, r1_start))?.at, r1_start, 30_000, now));
    const birth = first(msgs(o, "DBIRTH", ROBOT, r1_end, plc_end));
    if (!birth)
        items.push(now > plc_end ? bad("reborn on R1-Controller", "no DBIRTH between the controller's return and the PLC's")
            : wait("reborn on R1-Controller", "waiting for a DBIRTH"));
    else items.push(is_null(birth, GUARD) && value_in(birth, PLC_ACTIVE)?.value === true
        ? ok("reborn on R1-Controller", `born ${secs(birth.at - r1_end)} after the return with ${GUARD} null and the alert true`)
        : bad("reborn on R1-Controller", `the birth has ${GUARD} ${value_in(birth, GUARD)?.value} and the alert ${value_in(birth, PLC_ACTIVE)?.value}`));
    items.push(by_time("alert clears", "the Cell4-PLC alert false",
        first(points(o, ROBOT, PLC_ACTIVE, plc_end).filter(p => p.value === false))?.at,
        plc_end, 45_000, now));
    return items;
}

export function judge_b5 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const items: Item[] = [];
    items.push(by_time("CNC dies", "a CNC_M1 DDEATH",
        first(msgs(o, "DDEATH", CNC, start))?.at, start, 30_000, now));
    const raised = first(msgs(o, "DDATA", CNC, start, end).flatMap(m => m.metrics
        .filter(v => v.name.startsWith("Alerts/Connection/") && v.value === true)
        .map(() => m.at)));
    items.push(none_by("no connection alert", "a connection alert on CNC_M1", raised, start, end, now));
    const offline = (o.online ?? []).some(s => s.device == CNC && !s.online
        && s.at >= start && s.at <= end + 10_000);
    items.push(offline ? ok("Directory offline", "the Directory showed CNC_M1 offline")
        : now > end + 10_000 ? bad("Directory offline", "the Directory never showed CNC_M1 offline")
        : wait("Directory offline", "waiting for the Directory"));

    const birth = first(msgs(o, "DBIRTH", CNC, end));
    items.push(by_time("reborn", "a CNC_M1 DBIRTH", birth?.at, end, 60_000, now));
    if (!birth) return items;
    const vib = value_in(birth, "Health/Vibration_mm_s")?.value;
    const prog = value_in(birth, "Program/Number")?.value;
    const use = value_in(birth, SENSORS_IN_USE)?.value;
    items.push(vib !== null && vib !== undefined && prog === 1042 && use === false
        ? ok("birth values", "Vibration stored, Program/Number 1042 and In_Use false")
        : bad("birth values", `Vibration ${vib}, Program/Number ${prog}, In_Use ${use}`));
    items.push(by_time("In_Use returns", "In_Use true",
        first(points(o, CNC, SENSORS_IN_USE, birth.at + 1).filter(p => p.value === true))?.at,
        birth.at, 5000, now));
    const parts = valued(points(o, CNC, "Program/Parts_Made", birth.at));
    const fell = parts.findIndex((p, i) => i > 0 && p.value < parts[i - 1].value);
    items.push(fell >= 0 ? bad("parts never fall", `Parts_Made went from ${parts[fell - 1].value} to ${parts[fell].value}`)
        : now < birth.at + 30_000 ? wait("parts never fall", "watching Parts_Made")
        : ok("parts never fall", `${parts.length} values, none lower than the one before`));
    return items;
}

export function judge_b6 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const after = end + 10_000;
    const items: Item[] = [];
    const seen = (name: string, metric: string, value: any) => {
        const p = first(points(o, CNC, metric, start, after).filter(x => x.value === value));
        items.push(p ? ok(name, `${metric} ${value}`)
            : now > after ? bad(name, `${metric} was never ${value}`)
            : wait(name, `waiting for ${metric} ${value}`));
    };
    seen("alert raised", SENSORS_ACTIVE, true);
    seen("not in use", SENSORS_IN_USE, false);
    items.push(none_by("speed never null", "a null Spindle/Speed_rpm",
        first(data(o, CNC, "Spindle/Speed_rpm", start, after).filter(p => p.value === null))?.at,
        start, after, now));
    for (const m of ["Health/Vibration_mm_s", "Health/Vibration_High"]) {
        const n = data(o, CNC, m, start, after).filter(p => p.value === null).length;
        items.push(n > 1 ? bad(`one null ${m}`, `${n} nulls`)
            : now < after ? wait(`one null ${m}`, `${n} nulls so far`)
            : n == 1 ? ok(`one null ${m}`, "exactly one null") : bad(`one null ${m}`, "no null"));
    }
    items.push(by_time("In_Use returns", "In_Use true",
        first(points(o, CNC, SENSORS_IN_USE, end).filter(p => p.value === true))?.at, end, 10_000, now));
    return items;
}

/* C. Derived metrics */

function near (v: number, want: number, tol: number) {
    return Math.abs(v - want) <= tol;
}

/* A window's result in i3X and on the wire, by timestamp. */
/* A window's results. The historian also holds the value each birth
 * repeats, stamped with the birth's time, so a history point counts only
 * on a boundary of the window's period. Recorded DDATA counts whatever
 * its stamp, so a result off a boundary still fails. */
function window_results (o: Observed, device: string, metric: string, period = 600_000) {
    const out = new Map<number, any>();
    for (const h of o.history?.[`${device}/${metric}`] ?? [])
        if (h.ts % period == 0) out.set(h.ts, h.value);
    for (const p of data(o, device, metric)) out.set(p.ts, p.value);
    return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([ts, value]) => ({ ts, value }));
}

export function judge_c2 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), now = c.now;
    const items: Item[] = [];
    items.push(now >= start + 300_000 ? ok("observed", "5 minutes")
        : wait("observed", `${secs(now - start)} of 5 minutes`));
    const times = (name: string, metric: string, want: number) => {
        const vs = valued(data(o, CNC, metric, start));
        const off = vs.find(p => !near(p.value, want, 2));
        items.push(off ? bad(name, `${metric} was ${off.value}, not ${want} ± 2`)
            : vs.length >= 2 ? ok(name, `${vs.length} results of ${want} ± 2`)
            : wait(name, `${vs.length} results so far`));
    };
    times("cycle time", "Production/Cycle_Time_s", 120);
    times("cut time", "Production/Cut_Time_s", 90);

    const all = valued(points(o, CNC, "Program/Parts_Made"));
    const changes: Point[] = [];
    let prev = value_at(all.filter(p => p.at < start), Infinity);
    for (const p of all.filter(x => x.at >= start)) {
        if (prev !== undefined && p.value != prev) changes.push({ ...p, props: { from: prev } });
        prev = p.value;
    }
    const step = changes.find(p => p.value - p.props.from != 1);
    const gap = changes.findIndex((p, i) => i > 0 && !near(p.ts - changes[i - 1].ts, 120_000, 2000));
    items.push(step ? bad("parts", `Parts_Made went from ${step.props.from} to ${step.value}`)
        : gap > 0 ? bad("parts", `${secs(changes[gap].ts - changes[gap - 1].ts)} between parts`)
        : changes.length >= 2 ? ok("parts", `${changes.length} parts, one every 120 s`)
        : wait("parts", `${changes.length} parts so far`));

    const loads = valued(data(o, CNC, "Quality/Load_At_Part_pct", start));
    const stamps = new Set(changes.map(p => p.ts));
    const odd = loads.find(p => !stamps.has(p.ts) || p.value < 40 || p.value > 70);
    const matched = loads.filter(p => stamps.has(p.ts)).length;
    const want = Math.max(1, Math.floor(2 * changes.length / 3));
    items.push(odd ? bad("load at part", stamps.has(odd.ts)
            ? `Load_At_Part_pct was ${odd.value}, outside 40 to 70`
            : "a Load_At_Part_pct result has no Parts_Made change at its timestamp")
        : changes.length >= 2 && matched >= want ? ok("load at part", `${matched} of ${changes.length} parts gave a result`)
        : wait("load at part", `${matched} results for ${changes.length} parts`));

    const alarmed = (ts: number) => (o.events ?? []).some(e => e.event == "cnc_alarm"
        && e.start < ts && e.end > ts - 600_000);
    const windows = window_results(o, CNC, "Production/Parts_10min")
        .filter(w => w.value !== null && w.ts >= now - 660_000 && !alarmed(w.ts));
    const w = last(windows);
    items.push(!w ? wait("parts per 10 min", "no Production/Parts_10min result yet")
        : w.ts % 600_000 != 0 ? bad("parts per 10 min", `the window is stamped ${new Date(w.ts).toISOString()}, not on a 10 minute boundary`)
        : w.value == 5 ? ok("parts per 10 min", "5 parts in the latest window")
        : bad("parts per 10 min", `${w.value} parts in the latest window, not 5`));
    return items;
}

export function judge_c3 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const items: Item[] = [];
    const alarm = first(points(o, CNC, "Program/Mode", start).filter(p => p.value == "Alarm"));
    items.push(by_time("mode alarm", "Program/Mode Alarm", alarm?.at, start, 5000, now));
    const back = alarm && first(points(o, CNC, "Program/Mode", alarm.at + 1)
        .filter(p => p.value == "Idle" || p.value == "In cycle"));
    items.push(back ? ok("mode back", `Program/Mode ${back.value}`)
        : now > end + 30_000 ? bad("mode back", "Program/Mode did not leave Alarm")
        : wait("mode back", "waiting for Program/Mode to leave Alarm"));

    const count = valued(points(o, CNC, "Production/Alarm_Count"));
    const before = value_at(count.filter(p => p.at < start), Infinity);
    const now_count = last(count)?.value;
    const diff = before === undefined || now_count === undefined ? undefined : now_count - before;
    items.push(before === undefined ? bad("alarm count", "no Alarm_Count before the alarm")
        : diff! > 1 ? bad("alarm count", `Alarm_Count rose by ${diff}`)
        : diff == 1 ? ok("alarm count", `Alarm_Count rose from ${before} to ${now_count}`)
        : now > end + 30_000 ? bad("alarm count", "Alarm_Count did not rise")
        : wait("alarm count", "waiting for Alarm_Count to rise"));

    const red = first(points(o, SAFETY, "Stack_Light/Colour", start).filter(p => p.value == "Red"));
    const after = red && first(points(o, SAFETY, "Stack_Light/Colour", red.at + 1)
        .filter(p => p.value == "Green" || p.value == "Amber"));
    items.push(red && after ? ok("stack light", `Red, then ${after.value}`)
        : now > end + 30_000 ? bad("stack light", red ? "the stack light stayed Red" : "the stack light never showed Red")
        : wait("stack light", "waiting for Red and back"));

    /* Running in each move (cycle seconds 92 to 118) and not outside. */
    const running = points(o, ROBOT, "Status/Running");
    const cycles: number[] = [];
    for (let k = Math.ceil((start - 60_000) / model.CYCLE_MS); ; k++) {
        const base = k * model.CYCLE_MS;
        if (base + model.CYCLE_MS + 63_000 > now) break;
        cycles.push(base);
    }
    const wrong = cycles.flatMap(b => [
        value_at(running, b + 60_000) !== false ? `${value_at(running, b + 60_000)} at ${new Date(b + 60_000).toISOString()}, not false` : "",
        value_at(running, b + 105_000) !== true ? `${value_at(running, b + 105_000)} at ${new Date(b + 105_000).toISOString()}, not true` : "",
        value_at(running, b + model.CYCLE_MS + 60_000) !== false
            ? `${value_at(running, b + model.CYCLE_MS + 60_000)} at ${new Date(b + model.CYCLE_MS + 60_000).toISOString()}, not false` : "",
    ]).filter(x => x);
    items.push(wrong.length ? bad("running", `Status/Running ${wrong[0]}`)
        : cycles.length >= 2 ? ok("running", `true in each move and false outside, over ${cycles.length} cycles`)
        : wait("running", `${cycles.length} cycles seen`));

    const door = data(o, OVEN, "Door/Open", start).filter(p => p.value !== null);
    const changes = door.filter((p, i) => {
        const prev = i > 0 ? door[i - 1].value : value_at(points(o, OVEN, "Door/Open", -Infinity, start - 1), Infinity);
        return prev !== undefined && prev !== p.value;
    });
    const unfollowed = changes.find(ch => !points(o, OVEN, "Door/State", ch.at - 500, ch.at + 3000)
        .some(s => s.value == (ch.value ? "Open" : "Closed")));
    items.push(unfollowed && now > unfollowed.at + 3000
            ? bad("door state", `Door/State did not follow Door/Open ${unfollowed.value} within 3 s`)
        : changes.length && !unfollowed ? ok("door state", `Door/State followed ${changes.length} door changes`)
        : wait("door state", "waiting for the batch's door event"));
    return items;
}

export function judge_c4 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start");
    const items: Item[] = [];
    const sets = msgs(o, "DDATA", ROBOT, start).filter(m => m.metrics.some(v => DEGREES.includes(v.name)));
    const broken = sets.find(m => {
        const got = m.metrics.filter(v => DEGREES.includes(v.name));
        return DEGREES.some(d => !got.some(v => v.name == d)) || new Set(got.map(v => v.ts)).size != 1;
    });
    items.push(broken ? bad("pose group whole", `a DDATA held only ${broken.metrics.filter(v => DEGREES.includes(v.name)).map(v => v.name).join(", ")}`)
        : sets.length >= 3 ? ok("pose group whole", `${sets.length} sets, each whole with one timestamp`)
        : wait("pose group whole", `${sets.length} sets so far`));

    const rads = JOINTS.map(j => points(o, ROBOT, j));
    let checked = 0;
    let off: string | undefined;
    for (const m of sets)
        for (const v of m.metrics) {
            const n = DEGREES.indexOf(v.name);
            if (n < 0 || v.value === null) continue;
            const rad = value_at(rads[n], v.ts);
            if (rad === undefined) continue;
            checked++;
            if (!near(v.value, rad * DEG_PER_RAD, 1e-9)) off ??= `${v.name} ${v.value} against ${rad} rad`;
        }
    items.push(off ? bad("degrees", off)
        : checked >= 6 ? ok("degrees", `${checked} values equal rad × ${DEG_PER_RAD}`)
        : wait("degrees", `${checked} values checked`));

    const zones = ["Temperature/Mean_C", "Temperature/Spread_C", "Temperature/Uniform"];
    const oven = msgs(o, "DDATA", OVEN, start).filter(m => m.metrics.some(v => zones.includes(v.name)));
    const part = oven.find(m => zones.some(z => !value_in(m, z)));
    items.push(part ? bad("zones group whole", `a DDATA held only ${zones.filter(z => value_in(part, z)).join(", ")}`)
        : oven.length >= 3 ? ok("zones group whole", `${oven.length} sets, each whole`)
        : wait("zones group whole", `${oven.length} sets so far`));
    return items;
}

/* The dew point formula of Hall_Environment. */
export function dew_point (t: number, rh: number) {
    const g = Math.log(rh / 100) + 17.625 * t / (243.04 + t);
    return 243.04 * g / (17.625 - g);
}

/* How many gaps of each length, in seconds: "0 s x15, 20 s x15". */
function spread (gaps: number[]) {
    const n = new Map<number, number>();
    for (const g of gaps) n.set(g, (n.get(g) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => a[0] - b[0])
        .map(([g, k]) => `${g / 1000} s x${k}`).join(", ");
}

export function judge_c5 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), now = c.now;
    const items: Item[] = [];
    const ps = valued(data(o, HALL, DEW, start)).sort((a, b) => a.ts - b.ts);
    const done = now >= start + 300_000 && ps.length >= 25;
    const odd = ps.find(p => p.ts % 10_000 != 0);
    items.push(odd ? bad("on the boundary", `a Dew_Point_C is stamped ${new Date(odd.ts).toISOString()}`)
        : done ? ok("on the boundary", `${ps.length} results, each on a 10 s boundary`)
        : wait("on the boundary", `${ps.length} results so far`));

    const gaps = ps.slice(1).map((p, i) => p.ts - ps[i].ts);
    const uneven = gaps.find(g => g % 10_000 != 0);
    const exact = gaps.filter(g => g == 10_000).length;
    items.push(uneven !== undefined ? bad("spacing", `two results ${secs(uneven)} apart`)
        : !done ? wait("spacing", `${gaps.length} gaps so far`)
        : exact >= 0.9 * gaps.length ? ok("spacing", `${exact} of ${gaps.length} gaps are exactly 10 s`)
        : bad("spacing", `only ${exact} of ${gaps.length} gaps are exactly 10 s (${spread(gaps)})`));

    const temps = points(o, HALL, "Climate/Temp_C");
    const rhs = points(o, HALL, "Climate/RH_pct");
    let checked = 0;
    let off: string | undefined;
    for (const p of ps) {
        const t = value_at(temps, p.ts), rh = value_at(rhs, p.ts);
        if (t === undefined || rh === undefined) continue;
        checked++;
        const want = dew_point(t, rh);
        if (!near(p.value, want, 0.01)) off ??= `${p.value} against ${want.toFixed(3)} from ${t} °C and ${rh} %`;
    }
    items.push(off ? bad("formula", off)
        : done && checked ? ok("formula", `${checked} results match the formula`)
        : wait("formula", `${checked} results checked`));
    return items;
}

/* The Energy rules from cell4.json, as the engine is given them. */
export function device_rules (spec: Cell4, device: string) {
    const d = spec.devices.find(x => x.name == device);
    if (!d) throw new Error(`No device ${device} in the demo`);
    const metrics: Record<string, any> = {};
    for (const [p, m] of Object.entries(d.metrics)) {
        const x: any = { type: m.Sparkplug_Type };
        if (m.Derived !== undefined) x.derived = JSON.stringify(m.Derived);
        else if (m.Value !== undefined) x.value = m.Value;
        metrics[p] = x;
    }
    return engine_options({ metrics });
}

const replays = new Map<number, Record<string, number | null>>();

/* The 1-minute Energy windows ending at w, worked out by the rule
 * library from the meter's own model: the held sample before the
 * window and the 12 the meter publishes in it. */
export function energy_expected (spec: Cell4, w: number) {
    const hit = replays.get(w);
    if (hit) return hit;
    const { rules, sources } = device_rules(spec, ENERGY);
    const names = Object.values(ENERGY_WINDOWS);
    const pick = Object.fromEntries(names.map(n => [n, rules[n]]));
    const events: any[] = [];
    for (let t = w - 65_000; t < w; t += model.METER_MS) {
        const s = model.meter_sample(t);
        events.push({ t, input: "p", value: s.p_w }, { t, input: "wh", value: s.e_wh }, { end_batch: true });
    }
    events.push({ at: w + 10_000 });
    const out = replay(pick, events, { sources, start: w - 70_000, name: ENERGY });
    const got = Object.fromEntries(names.map(n => [n,
        (out.find(r => r.metric == n && r.t == w)?.value ?? null) as number | null]));
    replays.set(w, got);
    return got;
}

export function judge_c6 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start");
    const items: Item[] = [];
    const births = msgs(o, "DBIRTH", ENERGY).map(m => m.at);
    /* A window that began before the device's latest birth may have
     * lost samples to the reload, so it is skipped. */
    const whole = (w: number) => !births.some(b => b > w - 70_000 && b <= w + 5000);
    const wins = (metric: string) => valued(data(o, ENERGY, metric, start)).filter(p => whole(p.ts));
    const mean = wins(ENERGY_WINDOWS.mean);

    const all = Object.values(ENERGY_WINDOWS).flatMap(m => valued(data(o, ENERGY, m, start)));
    const odd = all.find(p => !Number.isFinite(p.ts) || p.ts % 60_000 != 0);
    items.push(odd ? bad("on the minute", Number.isFinite(odd.ts)
            ? `a window is stamped ${new Date(odd.ts).toISOString()}`
            : `a window value ${odd.value} at ${new Date(odd.at).toISOString()} has no timestamp`)
        : mean.length >= 2 ? ok("on the minute", "every window is stamped on a minute")
        : wait("on the minute", `${mean.length} windows so far`));

    const close = (key: keyof typeof ENERGY_WINDOWS) => {
        const ps = wins(ENERGY_WINDOWS[key]);
        let off: string | undefined;
        for (const p of ps) {
            const want = energy_expected(c.spec, p.ts)[ENERGY_WINDOWS[key]];
            if (want === null || want === undefined) continue;
            if (key == "readings" ? p.value < 11 || p.value > 13
                : Math.abs(p.value - want) > 0.005 * Math.abs(want))
                off ??= `${ENERGY_WINDOWS[key]} ${p.value} at ${new Date(p.ts).toISOString()}, expected ${want}`;
        }
        items.push(off ? bad(key, off)
            : ps.length >= 2 ? ok(key, `${ps.length} windows match the replay`)
            : wait(key, `${ps.length} windows so far`));
    };
    close("mean");
    close("peak");
    close("demand");
    close("readings");

    const demand = new Map(wins(ENERGY_WINDOWS.demand).map(p => [p.ts, p.value]));
    const pairs = mean.filter(p => demand.has(p.ts));
    const apart = pairs.find(p => Math.abs(demand.get(p.ts) - p.value) / p.value >= 0.1);
    items.push(apart ? bad("demand against mean", `Demand ${demand.get(apart.ts)} against Mean ${apart.value}`)
        : pairs.length >= 2 ? ok("demand against mean", `${pairs.length} windows within 10 %`)
        : wait("demand against mean", `${pairs.length} windows so far`));

    /* The coldest zone during the soak (batch seconds 180 to 420). */
    const zones = [1, 2, 3].map(n => points(o, OVEN, `Zones/${n}/Temp_C`));
    const soak = valued(data(o, OVEN, "Temperature/Coldest_Min_1min_C", start)).filter(p =>
        model.batch_s(p.ts - 60_000) >= 180 && model.batch_s(p.ts - 60_000) <= 360);
    let off: string | undefined;
    let checked = 0;
    for (const p of soak) {
        const vals: number[] = [];
        for (const z of zones) {
            const held = value_at(z, p.ts - 60_001);
            if (held !== undefined) vals.push(held);
            for (const x of z) if (x.value !== null && x.ts >= p.ts - 60_000 && x.ts < p.ts) vals.push(x.value);
        }
        if (!vals.length) continue;
        checked++;
        const want = Math.min(...vals);
        if (!near(p.value, want, 0.2)) off ??= `Coldest_Min_1min_C ${p.value} against ${want}`;
    }
    items.push(off ? bad("coldest zone", off)
        : checked ? ok("coldest zone", `${checked} soak windows match the zone values`)
        : wait("coldest zone", "waiting for a window inside the soak"));
    return items;
}

export function judge_c7 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const items: Item[] = [];
    items.push(by_time("dew point null", "a null Dew_Point_C",
        first(data(o, HALL, DEW, start).filter(p => p.value === null))?.at, start, 40_000, now));
    items.push(none_by("Hall stays alive", "a Hall_Environment DDEATH",
        first(msgs(o, "DDEATH", HALL, start))?.at, start, end + 25_000, now));

    const dew = (o.history?.[`${HALL}/${DEW}`] ?? []).filter(h => h.value !== null)
        .sort((a, b) => a.ts - b.ts);
    const co2 = (o.history?.[`${HALL}/${CO2}`] ?? []).filter(h => h.value !== null);
    const gap = dew.slice(1).map((h, i) => ({ from: dew[i].ts, to: h.ts }))
        .find(g => g.to - g.from > 40_000 && g.to > start && g.from < end + 25_000);
    const filled = gap && co2.some(h => h.ts > gap.from && h.ts < gap.to);
    items.push(gap && filled ? ok("i3X gap", `a ${secs(gap.to - gap.from)} gap in Dew_Point_C with CO2 points inside it`)
        : gap ? bad("i3X gap", "the gap in Dew_Point_C has no CO2 point inside it")
        : wait("i3X gap", "no gap of more than 40 s in Dew_Point_C's history yet"));
    items.push(by_time("values return", "a Dew_Point_C value",
        first(valued(data(o, HALL, DEW, end)))?.at, end, 25_000, now));
    return items;
}

export function judge_c8 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start");
    const items: Item[] = [];
    const F = "Temperature/Control_Zone_F", C = "Display/Control_Zone_C";
    const birth = first(msgs(o, "DBIRTH", OVEN, start).filter(m => value_in(m, F)));
    if (!birth) return [wait("new rule born", `waiting for an Oven_H1 DBIRTH with ${F}`)];
    const p = value_in(birth, F)!.props;
    items.push(p.derived === true && /^[0-9a-f]{12}$/.test(String(p.derivedRev ?? ""))
        ? ok("new rule born", `${F} with derived true and derivedRev ${p.derivedRev}`)
        : bad("new rule born", `${F} has derived ${p.derived} and derivedRev ${p.derivedRev}`));
    const z2 = points(o, OVEN, "Zones/2/Temp_C");
    const db = deadband(c, OVEN, "Zones/2/Temp_C");
    const check = (name: string, metric: string, fits: (v: number, z: number) => boolean, what: string) => {
        let n = 0;
        let off: string | undefined;
        for (const x of valued(points(o, OVEN, metric, birth.at))) {
            const z = value_at(z2, x.ts);
            if (z === undefined) continue;
            n++;
            if (!fits(x.value, z)) off ??= `${metric} ${x.value} with zone 2 at ${z}`;
        }
        items.push(off ? bad(name, off) : n ? ok(name, `${n} values ${what}`) : wait(name, "no value yet"));
    };
    check("°F", F, (v, z) => near(v, z * 1.8 + 32, 0.01 + 1.8 * db),
        `equal zone 2 × 1.8 + 32, within zone 2's deadband of ${db}`);
    check("whole °C", C, (v, z) => Number.isInteger(v) && near(v, z, 0.5 + db),
        `are whole and within 0.5 of zone 2, and its deadband of ${db}`);
    items.push(skip("lint", "cell4.test.ts asserts the texts the presenter sees"));
    return items;
}

const WINDOW_5MIN = 300_000;

export function judge_c9 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), now = c.now;
    const deaths = CELL_DEVICES.flatMap(d => msgs(o, "DDEATH", d, start));
    if (!deaths.length) return [wait("reload", "waiting for the save's reload")];
    const r = Math.min(...deaths.map(m => m.at));
    const end = r + 60_000;
    const items: Item[] = [];

    const each = CELL_DEVICES.map(d => {
        const died = msgs(o, "DDEATH", d, r, end);
        const born = died.length == 1 && msgs(o, "DBIRTH", d, died[0].at, end).length > 0;
        return { d, deaths: died.length, born };
    });
    const extra = each.find(e => e.deaths > 1);
    const missing = each.filter(e => !(e.deaths == 1 && e.born)).map(e => e.d);
    items.push(extra ? bad("one reload each", `${extra.d} died ${extra.deaths} times`)
        : !missing.length ? ok("one reload each", "each cell device died once and was born again")
        : now > end ? bad("one reload each", `not reloaded once: ${missing.join(", ")}`)
        : wait("one reload each", `waiting for ${missing.join(", ")}`));

    /* The DBIRTH after the reload carries the last window's result, so
     * the window that spans the reload is the first stamped after it. A
     * null is published once, so when an earlier reload had already lost
     * the window before, this one shows only as a null in the DBIRTH and
     * nothing at its end. */
    const spans = (Math.floor(r / WINDOW_5MIN) + 1) * WINDOW_5MIN;
    const window = first(data(o, CNC, "Production/In_Cycle_5min_pct", r).filter(p => p.ts > r));
    const reborn = first(msgs(o, "DBIRTH", CNC, r));
    items.push(!window ? wait("window lost", "waiting for the next In_Cycle_5min_pct window")
        : window.ts > spans && is_null(reborn, "Production/In_Cycle_5min_pct")
            ? ok("window lost", "the window before the reload was already null, and nothing came for the one it cut")
        : window.value === null ? ok("window lost", "the first window after the reload is null")
        : bad("window lost", `the window stamped ${iso(window.ts)}, after the reload at ${iso(r)}, is ${window.value}`));

    const loads = valued(points(o, ROBOT, "Production/Loads"));
    const lb = last(loads.filter(p => p.at < r)), la = first(loads.filter(p => p.at > r));
    items.push(!lb ? bad("loads carried", "no Loads value before the reload")
        : !la ? wait("loads carried", "waiting for Loads after the reload")
        : la.value >= lb.value ? ok("loads carried", `Loads ${lb.value} before and ${la.value} after`)
        : bad("loads carried", `Loads fell from ${lb.value} to ${la.value}`));

    const open = valued(points(o, OVEN, "Door/Open"));
    const counts = valued(points(o, OVEN, "Door/Openings"));
    const ob = last(counts.filter(p => p.at < r)), oa = last(counts.filter(p => p.at > r));
    if (!ob) items.push(bad("openings carried", "no Door/Openings before the reload"));
    else if (!oa || now < end) items.push(wait("openings carried", "waiting for Door/Openings after the reload"));
    else {
        let prev = state_at(open, ob.at);
        let edges = 0;
        for (const p of open.filter(x => x.at > ob.at && x.at <= oa.at)) {
            if (prev === false && p.value === true) edges++;
            prev = p.value;
        }
        items.push(oa.value - ob.value == edges
            ? ok("openings carried", `Door/Openings rose by ${edges}, the openings seen`)
            : bad("openings carried", `Door/Openings rose by ${oa.value - ob.value} with ${edges} openings seen`));
    }

    const wins = valued(data(o, ENERGY, ENERGY_WINDOWS.mean)).map(p => p.ts)
        .filter(ts => ts >= r - 120_000).sort((a, b) => a - b);
    const hole = wins.slice(1).find((ts, i) => ts - wins[i] != 60_000);
    items.push(hole !== undefined ? bad("energy windows go on", `no Energy window between ${new Date(hole - 60_000).toISOString()} and the next`)
        : wins.length && wins[0] <= r && last(wins) >= r + 60_000
            ? ok("energy windows go on", `${wins.length} windows with no gap`)
        : wait("energy windows go on", "waiting for windows either side of the reload"));
    items.push(none_by("utilities untouched", "a Demo_Utilities_Edge NBIRTH",
        first(msgs(o, "NBIRTH", UTILITIES, start))?.at, start, end, now));
    return items;
}

export function judge_c10 (o: Observed, c: Ctx): Item[] {
    const brk = need(c.t.break, "break");
    const items: Item[] = [];
    const BROKEN = "Batch/Broken", SPARE = "Temperature/Spare_C";
    const b = first(msgs(o, "DBIRTH", OVEN, brk).filter(m => value_in(m, BROKEN)));
    if (!b) items.push(wait("broken rule null", "waiting for an Oven_H1 DBIRTH with Batch/Broken"));
    else {
        /* The controller is polled every 2 s, so the DBIRTH can come
         * before the first reading. The values then follow it. */
        const empty = read_metrics(c, OVEN).filter(m =>
            !valued(points(o, OVEN, m, b.at, c.t.heal)).length);
        if (empty.length && c.t.heal === undefined)
            items.push(wait("broken rule null", `waiting for ${empty.join(", ")}`));
        else items.push(value_in(b, BROKEN)!.value === null && !empty.length
            ? ok("broken rule null", "Batch/Broken null and every read metric has a value")
            : bad("broken rule null", `Batch/Broken ${value_in(b, BROKEN)!.value}, no value for ${empty.join(", ") || "none"}`));
    }
    items.push(skip("agent log",
        "TODO: read the cell Edge Agent's log for \"Batch/Broken is null: the rule has a problem\""));

    if (c.t.heal !== undefined) {
        const h = first(msgs(o, "DBIRTH", OVEN, c.t.heal));
        items.push(!h ? wait("healed", "waiting for an Oven_H1 DBIRTH after heal")
            : value_in(h, BROKEN) ? bad("healed", "Batch/Broken is still there")
            : ok("healed", "Batch/Broken is gone"));
    }
    else items.push(wait("healed", "heal has not run"));

    const inject = c.t.inject;
    if (inject === undefined) {
        items.push(wait("not deployed", "inject has not run"));
        return items;
    }
    /* A metric whose rule was removed keeps a tag with no rule. */
    const has = (cfg: any) => (cfg?.devices ?? []).find((d: any) => d?.deviceId == OVEN)
        ?.tags?.some((t: any) => t?.Name == SPARE && t.derived !== undefined);
    const cfgs = (o.configs ?? []).filter(s => s.node == CELL && s.at >= inject);
    items.push(!cfgs.length ? wait("not deployed", "no config read yet")
        : !has(cfgs[0].config) ? ok("not deployed", `the config lacked ${SPARE} after the inject`)
        : bad("not deployed", `the config already held ${SPARE} after the inject`));
    items.push(cfgs.some(s => has(s.config)) ? ok("deployed on save", `the config holds ${SPARE}`)
        : wait("deployed on save", "waiting for the presenter's save"));
    const z1 = points(o, OVEN, "Zones/1/Temp_C"), z3 = points(o, OVEN, "Zones/3/Temp_C");
    const tol = 0.01 + deadband(c, OVEN, "Zones/1/Temp_C") + deadband(c, OVEN, "Zones/3/Temp_C");
    let n = 0;
    let off: string | undefined;
    for (const p of valued(data(o, OVEN, SPARE, inject))) {
        const a = value_at(z1, p.ts), b3 = value_at(z3, p.ts);
        if (a === undefined || b3 === undefined) continue;
        n++;
        if (!near(p.value, b3 - a, tol)) off ??= `${SPARE} ${p.value} against ${b3 - a}`;
    }
    items.push(off ? bad("spare formula", off) : n ? ok("spare formula", `${n} values equal z3 - z1`)
        : wait("spare formula", `no ${SPARE} value yet`));
    return items;
}

/* D. Preferred source */

const iso = (ts: number) => Number.isFinite(ts) ? new Date(ts).toISOString() : String(ts);

export function judge_d2 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), end = need(c.t.end, "end"), now = c.now;
    const items: Item[] = [];
    const J6 = JOINTS[5];
    const on = first(points(o, ROBOT, STREAM_IN_USE, start).filter(p => p.value === true));
    if (!on) return [by_time("takes over", "In_Use true", undefined, end, 5000, now)];
    const stamped = JOINTS.some(j => points(o, ROBOT, j, start).some(p => p.ts == on.ts));
    items.push(stamped ? ok("takes over", "In_Use true at a stream sample's timestamp")
        : now < on.at + 2000 ? wait("takes over", "waiting for the stream sample")
        : bad("takes over", "In_Use true is not stamped at any joint value's timestamp"));

    const off = first(points(o, ROBOT, STREAM_IN_USE, on.at + 1).filter(p => p.value === false));
    if (!off) {
        items.push(by_time("returns", "In_Use false", undefined, end, 10_000, now));
        return items;
    }
    /* The controller's backfill can arrive before In_Use false, so the
     * last stream sample is the newest J6 value up to In_Use false, and
     * the stream has stopped if fewer than 20 Hz of values follow it. */
    const j6 = valued(points(o, ROBOT, J6, on.at - 1000)).filter(p => p.ts >= on.ts);
    const caught = j6.filter(p => p.ts <= off.ts);
    const lastp = caught.reduce((a, p) => p.ts > a.ts ? p : a, caught[0] ?? { ts: on.ts } as Point);
    const after = j6.filter(p => p.ts > off.ts && p.ts <= off.ts + 1000).length;
    items.push(after > 2
        ? bad("returns", `${after} J6 values in the second after In_Use false ${iso(off.ts)}`)
        : off.ts >= lastp.ts && off.ts <= lastp.ts + 1
        ? ok("returns", "In_Use false just after the last stream sample")
        : bad("returns", `In_Use false is stamped ${iso(off.ts)}, the last stream sample ${iso(lastp.ts)}, In_Use true ${iso(on.ts)}`));

    const span = (lastp.ts - on.ts) / 1000;
    const rate = span >= 1 ? caught.length / span : 0;
    items.push(rate >= 15 ? ok("20 Hz", `${rate.toFixed(1)} J6 values a second`)
        : bad("20 Hz", `${rate.toFixed(1)} J6 values a second over ${span.toFixed(1)} s`));

    const quiet_to = off.at + 3000;
    const robot_metrics = [...JOINTS, "Gripper/Closed"];
    const nulled = first(robot_metrics.flatMap(m => data(o, ROBOT, m, start, quiet_to))
        .filter(p => p.value === null).map(p => p.at).sort((a, b) => a - b));
    const died = first(msgs(o, "DDEATH", ROBOT, start, quiet_to))?.at;
    const fault = first(points(o, ROBOT, STREAM_FAULT, start, quiet_to).filter(p => p.value != "None"));
    items.push(nulled !== undefined ? bad("clean", "a joint or the gripper went null")
        : died !== undefined ? bad("clean", "Robot_R1 died")
        : fault ? bad("clean", `Fault was ${fault.value}`)
        : now < quiet_to ? wait("clean", "watching for nulls, deaths and faults")
        : ok("clean", "no null, no death and Fault None"));

    const fill = points(o, ROBOT, JOINTS[0]).some(p => p.ts > lastp.ts && p.ts <= lastp.ts + 2000);
    items.push(fill ? ok("backfill", "a controller value within 2 s of the last stream sample")
        : now < off.at + 5000 ? wait("backfill", "waiting for the controller's values")
        : bad("backfill", "no controller value within 2 s of the last stream sample"));

    const res = caught.map(p => p.value - model.joints_smooth(p.ts)[5]);
    const p2p = res.length ? Math.max(...res) - Math.min(...res) : 0;
    items.push(p2p >= 0.08 ? ok("ripple", `J6 ripple ${p2p.toFixed(3)} rad peak to peak`)
        : bad("ripple", `J6 ripple only ${p2p.toFixed(3)} rad peak to peak`));
    return items;
}

export function judge_d3 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start");
    const down = need(c.t.down_start, "down_start"), up = need(c.t.down_end, "down_end");
    const now = c.now;
    const items: Item[] = [];
    items.push(none_by("Robot stays alive", "a Robot_R1 DDEATH",
        first(msgs(o, "DDEATH", ROBOT, start))?.at, start, up + 10_000, now));
    items.push(by_time("controller alert", "the R1-Controller alert true",
        first(points(o, ROBOT, R1_ACTIVE, down).filter(p => p.value === true))?.at, down, 30_000, now));
    const status = ["Status/Word", "Status/Running", "Status/Homed", "Status/Fault", "Status/Program",
        "Motion/TCP_Speed_mm_s"];
    const late = status.map(m => first(data(o, ROBOT, m, down).filter(p => p.value === null))?.at);
    items.push(by_time("status null", "every status metric null",
        late.every(a => a !== undefined) ? Math.max(...late as number[]) : undefined, down, 10_000, now));

    const ce = first(points(o, ROBOT, STREAM_IN_USE, down).filter(p => p.value === false))?.at;
    if (ce === undefined) {
        items.push(wait("joints carry on", "waiting for the capture to end"));
        return items;
    }
    const quiet = JOINTS.filter(j => !valued(data(o, ROBOT, j, down + 2000, ce)).length);
    items.push(quiet.length ? bad("joints carry on", `no value during the capture for ${quiet.join(", ")}`)
        : ok("joints carry on", "every joint had values until the capture ended"));
    const nulls = JOINTS.map(j => data(o, ROBOT, j, down, up + 2000).filter(p => p.value === null).length);
    items.push(nulls.some(n => n > 1) ? bad("one null each", `nulls per joint: ${nulls.join(", ")}`)
        : now < up + 2000 ? wait("one null each", `nulls per joint so far: ${nulls.join(", ")}`)
        : nulls.every(n => n == 1) ? ok("one null each", "each joint went null once")
        : bad("one null each", `nulls per joint: ${nulls.join(", ")}`));
    /* The OPC UA driver retries its session with gaps that grow to
     * 20 s, so the controller can take that long to reconnect. */
    const back = JOINTS.map(j => first(valued(data(o, ROBOT, j, up)))?.at);
    items.push(by_time("joints return", "a value for every joint",
        back.every(a => a !== undefined) ? Math.max(...back as number[]) : undefined, up, 25_000, now));
    return items;
}

export function judge_d4 (o: Observed, c: Ctx): Item[] {
    const cs = need(c.t.cap_start, "cap_start"), ce = need(c.t.cap_end, "cap_end");
    const thaw = c.t.thaw, now = c.now;
    const items: Item[] = [];
    const on = first(points(o, ROBOT, STREAM_IN_USE, cs, ce + 3000).filter(p => p.value === true));
    items.push(on ? ok("takes over", "In_Use went true during the capture")
        : now > ce + 3000 ? bad("takes over", "In_Use never went true")
        : wait("takes over", "waiting for In_Use true"));
    if (!on) return items;
    const off = first(points(o, ROBOT, STREAM_IN_USE, on.at + 1).filter(p => p.value === false));
    if (!off || thaw === undefined) {
        items.push(wait("quiet", "waiting for the capture to end and the thaw"));
        return items;
    }
    const lastp = last(valued(data(o, ROBOT, JOINTS[0], on.at, off.at)));
    const from = (lastp?.at ?? off.at) + 3000;
    items.push(none_by("quiet", "an Axes/1 DDATA while frozen",
        first(data(o, ROBOT, JOINTS[0], from, thaw - 1))?.at, from, thaw, now));
    items.push(by_time("after thaw", "an Axes/1 value",
        first(valued(data(o, ROBOT, JOINTS[0], thaw)))?.at, thaw, 2000, now));
    return items;
}

export type FaultCase = "clock" | "disagreement" | "timeout" | "driver";

export function judge_d5 (fault: FaultCase): Judge {
    return (o, c) => {
        const start = need(c.t.start, "start"), now = c.now;
        const items: Item[] = [];
        const faults = points(o, ROBOT, STREAM_FAULT, start);
        const seen = (value: string, from: number) => first(faults.filter(p => p.value == value && p.at >= from));
        if (fault == "clock") {
            const cs = need(c.t.clean_start, "clean_start"), ce = need(c.t.clean_end, "clean_end");
            items.push(by_time("Clock", "Fault Clock", seen("Clock", start)?.at, start, 5000, now));
            const listed = (o.alerts ?? []).some(a => a.type == PREFERRED_ALERT && a.at >= start
                && a.devices.includes(ROBOT));
            items.push(listed ? ok("alert listed", "the Directory listed the preferred source alert")
                : now > cs ? bad("alert listed", "the Directory never listed Robot_R1 under the preferred source alert type")
                : wait("alert listed", "waiting for the Directory"));
            items.push(none_by("not used", "In_Use true",
                first(points(o, ROBOT, STREAM_IN_USE, start, cs).filter(p => p.value === true))?.at,
                start, cs, now));
            items.push(by_time("clears", "Fault None", seen("None", cs)?.at, cs, ce - cs + 5000, now));
        }
        if (fault == "disagreement") {
            const cs = need(c.t.clean_start, "clean_start"), ce = need(c.t.clean_end, "clean_end");
            const dis = seen("Disagreement", start);
            items.push(by_time("Disagreement", "Fault Disagreement", dis?.at, start, 10_000, now));
            if (dis) {
                const use = state_at(points(o, ROBOT, STREAM_IN_USE), dis.at);
                items.push(use === true ? ok("still in use", "In_Use true when the fault was raised")
                    : bad("still in use", `In_Use was ${use} when the fault was raised`));
                items.push(none_by("persists", "Fault None before the clean capture",
                    first(faults.filter(p => p.value == "None" && p.at > dis.at && p.at < cs))?.at,
                    dis.at, cs, now));
                const reset = c.t.reset;
                const from = reset ?? cs;
                items.push(by_time("clears", "Fault None", seen("None", cs)?.at, from,
                    reset !== undefined ? 60_000 : ce - cs + 5000, now));
            }
        }
        if (fault == "timeout") {
            const end = need(c.t.end, "end");
            const to = seen("Timeout", start);
            items.push(by_time("Timeout", "Fault Timeout", to?.at, start, 60_000, now));
            if (to) items.push(by_time("clears", "Fault None", seen("None", to.at + 1)?.at, end, 75_000, now));
        }
        if (fault == "driver") {
            const drv = seen("Driver", start);
            items.push(by_time("Driver", "Fault Driver", drv?.at, start, 90_000, now));
            if (drv) {
                const life = last(o.msgs.filter(m => m.device == ROBOT && m.at <= drv.at
                    && (m.kind == "DBIRTH" || m.kind == "DDEATH")));
                items.push(life?.kind == "DBIRTH" ? ok("robot online", "Robot_R1 was alive with the fault")
                    : bad("robot online", "Robot_R1 was dead when the fault was raised"));
            }
            const heal = c.t.heal;
            if (heal === undefined) items.push(wait("clears", "heal has not run"));
            else items.push(by_time("clears", "Fault None", seen("None", heal)?.at, heal, 90_000, now));
        }
        return items;
    };
}

export function judge_d6 (o: Observed, c: Ctx): Item[] {
    const now = c.now;
    const items: Item[] = [];
    const stream = c.conn["R1-Stream"];
    const paused = latest(o.infos, s => s.device == ROBOT
        && JSON.stringify(s.info?.preferredPaused) == JSON.stringify([stream]));
    items.push(paused ? ok("paused saved", "preferredPaused holds R1-Stream")
        : wait("paused saved", "waiting for the presenter to pause R1-Stream and save"));
    const pause = c.t.pause;
    if (pause === undefined) return items;
    const b = first(msgs(o, "DBIRTH", ROBOT, pause));
    items.push(!b ? wait("birth without", "waiting for a Robot_R1 DBIRTH")
        : b.metrics.some(m => m.name.startsWith("Preferred_Source/R1-Stream/"))
            ? bad("birth without", "the DBIRTH still has Preferred_Source/R1-Stream metrics")
        : ok("birth without", "no Preferred_Source/R1-Stream metric in the DBIRTH"));

    const cs = c.t.cap_start, ce = c.t.cap_end;
    if (cs === undefined || ce === undefined) {
        items.push(wait("capture", "the capture has not run"));
        return items;
    }
    const st = (o.status ?? []).filter(s => s.id == "mqtt-1");
    const s0 = last(st.filter(s => s.at <= cs)), s1 = first(st.filter(s => s.at >= ce));
    items.push(!s0 || !s1 ? wait("stream ran", "waiting for the mock's counts")
        : s1.delivered - s0.delivered >= 150 ? ok("stream ran", `${s1.delivered - s0.delivered} stream messages`)
        : bad("stream ran", `only ${s1.delivered - s0.delivered} stream messages`));
    const ts = data(o, ROBOT, JOINTS[0], cs, ce).map(p => p.ts).sort((a, b) => a - b);
    let most = 0;
    for (let i = 0, j = 0; i < ts.length; i++) {
        while (ts[i] - ts[j] >= 1000) j++;
        most = Math.max(most, i - j + 1);
    }
    items.push(most > 2 ? bad("1 Hz", `${most} Axes/1 values within one second`)
        : now < ce ? wait("1 Hz", "the capture is running")
        : ok("1 Hz", "Axes/1 stayed at the controller's rate"));
    const hist = o.history?.[`${ROBOT}/${STREAM_IN_USE}`];
    const unp = c.t.unpause ?? Infinity;
    items.push(!hist ? wait("i3X", "no i3X history read yet")
        : hist.some(h => h.value !== null && h.ts > pause && h.ts < unp)
            ? bad("i3X", "In_Use has a value stamped after the pause")
        : ok("i3X", "no In_Use value after the pause"));
    const unpause = c.t.unpause;
    items.push(unpause === undefined ? wait("unpaused", "waiting for the presenter to unpause and save")
        : msgs(o, "DBIRTH", ROBOT, unpause).some(m => value_in(m, STREAM_IN_USE))
            ? ok("unpaused", "In_Use is back in the DBIRTH")
        : wait("unpaused", "waiting for a DBIRTH with In_Use"));
    return items;
}

/* E. Disable and enable */

export function robot_enabled (cfg: any) {
    const e = (cfg?.devices ?? []).find((d: any) => d?.deviceId == ROBOT);
    return e ? e.enabled !== false : undefined;
}

export function judge_e (o: Observed, c: Ctx): Item[] {
    const now = c.now;
    const items: Item[] = [];
    const off = c.t.off;
    if (off === undefined) return [wait("disabled", "waiting for the config to have Robot_R1 enabled false")];
    items.push(ok("disabled", "the config entry has enabled false"));
    const from = off - 5000;
    const death = first(msgs(o, "DDEATH", ROBOT, from));
    items.push(by_time("Robot dies", "a Robot_R1 DDEATH", death?.at, from, 35_000, now));
    if (death) {
        const until = Math.min(death.at + 60_000, c.t.on ?? Infinity);
        items.push(none_by("stays dead", "a Robot_R1 DBIRTH",
            first(msgs(o, "DBIRTH", ROBOT, death.at, until - 1))?.at, death.at, death.at + 60_000, now));
        const offline = (o.online ?? []).some(s => s.device == ROBOT && !s.online && s.at >= death.at);
        items.push(offline ? ok("Directory offline", "the Directory showed Robot_R1 offline")
            : wait("Directory offline", "waiting for the Directory"));
    }
    const sb = first(msgs(o, "DBIRTH", SAFETY, from));
    if (!sb) items.push(wait("Safety_PLC carries on", "waiting for the reload's Safety_PLC DBIRTH"));
    else {
        const died = first(msgs(o, "DDEATH", SAFETY, sb.at, c.t.on ?? Infinity));
        const bits = first(data(o, SAFETY, "Stack_Light/Bits", sb.at + 1))?.at;
        items.push(died ? bad("Safety_PLC carries on", "Safety_PLC died after the reload")
            : by_time("Safety_PLC carries on", "a Stack_Light/Bits DDATA", bits, sb.at, 120_000, now));
        const st = (o.status ?? []).filter(s => s.id == "mqtt-2" && s.at >= from);
        items.push(st.length >= 2 && last(st).delivered > st[0].delivered
            ? ok("PLC mock delivers", `${last(st).delivered - st[0].delivered} messages`)
            : wait("PLC mock delivers", "waiting for the mock's count to rise"));
    }
    const on = c.t.on;
    items.push(on === undefined ? wait("back on", "waiting for the presenter to turn Publishing on")
        : by_time("back on", "a Robot_R1 DBIRTH", first(msgs(o, "DBIRTH", ROBOT, on - 5000))?.at,
            on - 5000, 65_000, now));
    return items;
}

/* F. The gateway swap */

const FIRST_VALUES_MS = 5000;

export function judge_f1 (o: Observed, c: Ctx): Item[] {
    const start = need(c.t.start, "start"), now = c.now;
    const items: Item[] = [];
    const nd = first(msgs(o, "NDEATH", CELL, start));
    const nb = nd && first(msgs(o, "NBIRTH", CELL, nd.at));
    items.push(by_time("pod restart", "a cell NDEATH and NBIRTH", nb?.at, start, 300_000, now));
    const dep = latest(o.deployments, s => s.node == CELL)?.deployment;
    const drivers = Object.keys(dep?.values?.drivers ?? {}).map(k => k.toLowerCase());
    items.push(drivers.includes("cell4-plc-b") ? ok("driver deployed", "values.drivers holds Cell4-PLC-B")
        : wait("driver deployed", "values.drivers lacks Cell4-PLC-B"));
    if (!nd || !nb) return items;

    const LOADS = "Production/Loads";
    const before = last(valued(points(o, ROBOT, LOADS, -Infinity, nd.at)));
    const rb = first(msgs(o, "DBIRTH", ROBOT, nb.at));
    const after = first(valued(points(o, ROBOT, LOADS, nb.at)));
    const born = value_in(rb, LOADS)?.value;
    items.push(!rb || !after ? wait("loads reset", "waiting for Robot_R1's Loads after the restart")
        : !(born === null || born === 0) ? bad("loads reset", `Loads was ${born} in the new birth`)
        : !before ? bad("loads reset", "no Loads value before the restart")
        : after.value < before.value ? ok("loads reset", `Loads ${before.value} before and ${after.value} after`)
        : bad("loads reset", `Loads ${after.value} after the restart is not below ${before.value}`));

    const cb = first(msgs(o, "DBIRTH", CNC, nb.at));
    const controller = read_metrics(c, CNC).filter(m =>
        c.spec.devices.find(d => d.name == CNC)!.metrics[m].Connection === undefined);
    /* The birth waits for the connection, and the controller pushes its
     * values once the driver has subscribed, so they can follow the
     * birth by a moment. */
    const late = cb ? controller.filter(m =>
        !valued(points(o, CNC, m, cb.at, cb.at + FIRST_VALUES_MS)).length) : [];
    const program = cb && first(valued(points(o, CNC, "Program/Number", cb.at)))?.value;
    items.push(!cb ? wait("CNC waits", "waiting for a CNC_M1 DBIRTH")
        : late.length ? (now < cb.at + FIRST_VALUES_MS
            ? wait("CNC waits", `waiting for ${late.join(", ")}`)
            : bad("CNC waits", `no value within 5 s of the birth for ${late.join(", ")}`))
        : program !== 1042 ? bad("CNC waits", "Program/Number is not 1042")
        : ok("CNC waits", "every M1-Controller value within 5 s of the birth, and Program/Number 1042"));
    return items;
}

export function judge_f2 (o: Observed, c: Ctx): Item[] {
    const now = c.now;
    const items: Item[] = [];
    const b = c.conn["Cell4-PLC-B"], stream = c.conn["R1-Stream"];
    const safety = latest(o.infos, s => s.device == SAFETY)?.info;
    items.push(safety?.connection == b && !(safety?.connections?.length)
        ? ok("Safety_PLC moved", "Safety_PLC reads only Cell4-PLC-B")
        : wait("Safety_PLC moved", "waiting for Safety_PLC's Move metrics save"));
    const robot = latest(o.infos, s => s.device == ROBOT)?.info;
    items.push(JSON.stringify(robot?.connections) == JSON.stringify([b, stream])
        ? ok("Robot moved", "Robot_R1 lists Cell4-PLC-B and R1-Stream")
        : wait("Robot moved", "waiting for Robot_R1's Move metrics save"));
    const rb = last(msgs(o, "DBIRTH", ROBOT));
    items.push(value_in(rb, GUARD)?.props.connection == b
        ? ok("birth names Cell4-PLC-B", `${GUARD} reads through Cell4-PLC-B`)
        : wait("birth names Cell4-PLC-B", "waiting for a Robot_R1 DBIRTH after the move"));

    const ds = c.t.drop_start, de = c.t.drop_end;
    if (ds === undefined || de === undefined) {
        items.push(wait("drop", "plc-down has not run"));
        return items;
    }
    const alerted = first(msgs(o, "DDATA", ROBOT, ds, de).filter(m => m.metrics
        .some(v => v.name.startsWith("Alerts/Connection/") && v.value === true)))?.at;
    items.push(none_by("no Robot alert", "a Robot_R1 connection alert", alerted, ds, de, now));
    items.push(none_by("Safety_PLC alive", "a Safety_PLC DDEATH",
        first(msgs(o, "DDEATH", SAFETY, ds, de))?.at, ds, de, now));
    items.push(by_time("CNC alert", "CNC_M1's Cell4-PLC alert true",
        first(points(o, CNC, PLC_ACTIVE, ds).filter(p => p.value === true))?.at, ds, 30_000, now));
    return items;
}

/* Every judge, by step id. */
export const JUDGES: Record<string, Judge> = {
    "baseline":         judge_baseline,
    "B1":               judge_b1,
    "B3":               judge_b3,
    "B4":               judge_b4,
    "B5":               judge_b5,
    "B6":               judge_b6,
    "C2":               judge_c2,
    "C3":               judge_c3,
    "C4":               judge_c4,
    "C5":               judge_c5,
    "C6":               judge_c6,
    "C7":               judge_c7,
    "C8":               judge_c8,
    "C9":               judge_c9,
    "C10":              judge_c10,
    "D2":               judge_d2,
    "D3":               judge_d3,
    "D4":               judge_d4,
    "D5-clock":         judge_d5("clock"),
    "D5-disagreement":  judge_d5("disagreement"),
    "D5-timeout":       judge_d5("timeout"),
    "D5-driver":        judge_d5("driver"),
    "D6":               judge_d6,
    "E":                judge_e,
    "F1":               judge_f1,
    "F2":               judge_f2,
};

/* One line per item, then the step's state. */
export function report (v: Verdict): string {
    const mark: Record<State, string> = { pass: "pass", fail: "FAIL", wait: "wait", skip: "skip" };
    return [
        `${v.id}: ${v.state.toUpperCase()}`,
        ...v.items.map(i => `  ${mark[i.state].padEnd(4)} ${i.name}: ${i.detail}`),
    ].join("\n");
}
