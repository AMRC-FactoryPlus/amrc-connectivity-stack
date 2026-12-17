/*
 * ACS Edge Agent
 * Edge Agent demo: the mocks of the demo plant, driven by its model
 * Copyright 2026 University of Sheffield
 *
 * One process serves every Cell 4 mock from the plant model in
 * `../demo/model.ts`, so the robot's controller and its motion stream
 * follow one curve, and the meter follows the spindle and the heater.
 * Each live mock wraps one of the rig's mocks:
 *
 *   OPC UA  An OpcuaMock built from a one-event fixture holding the
 *           starting values, so its nodes exist. On each epoch second
 *           the wrapper sets every node whose model value changed.
 *           After every start and every thaw it sets every node,
 *           because a start rebuilds the nodes from the fixture.
 *   MQTT    An MqttMock with no fixture. The wrapper publishes with
 *           `send()` at each mock's rate: the robot's stream at 20 Hz
 *           only during a capture or a flicker, the PLCs on change and
 *           every 5 s, M1's sensors at 2 Hz and the meter on every 5 s
 *           boundary.
 *   REST    An HttpMock whose live hook works out each response from
 *           the model at the time of the request.
 *
 * `stop`, `start` and `drop` act on the wrapped mock. `freeze` stops
 * the live pushes (a REST mock keeps serving the values of the moment
 * it froze), and `thaw` resyncs.
 *
 * The extra control routes are `POST /mocks/<id>/tweak`, which takes
 * any of `capture`, `offset`, `skew_ms`, `flicker`, `fail` and `reset`,
 * and `POST /model`, which injects an event into the model.
 */

import type { Fixture, FixtureEvent, OpcuaValue } from "../../fixtures/drivers/fixture.js";
import * as model from "../demo/model.js";
import type { Protocol, RigConnection } from "../rig.js";
import { HttpMock, LiveResponse } from "./http.js";
import type { Mock, MockStatus } from "./mock.js";
import { MqttMock } from "./mqtt.js";
import { OpcuaMock } from "./opcua.js";

export const CELL_NODE = "Demo_Cell4_Edge";
export const UTILITIES_NODE = "Demo_Utilities_Edge";

/* The in-cluster name of the demo plant's Service. */
export const DEMO_HOST = "demo-plant.acs-demo.svc.cluster.local";

export interface DemoMockSpec {
    id:         string,
    protocol:   Protocol,
    /* The connection the mock stands for. */
    name:       string,
    node:       string,
    port:       number,
    base_path?: string,
}

/* Every mock in the demo plant, with the ports the demo connections
 * point at. */
export const DEMO_MOCKS: DemoMockSpec[] = [
    { id: "opcua-1", protocol: "OPC UA", name: "R1-Controller", node: CELL_NODE, port: 4840 },
    { id: "opcua-2", protocol: "OPC UA", name: "M1-Controller", node: CELL_NODE, port: 4841 },
    { id: "mqtt-1", protocol: "MQTT", name: "R1-Stream", node: CELL_NODE, port: 1883 },
    { id: "mqtt-2", protocol: "MQTT", name: "Cell4-PLC", node: CELL_NODE, port: 1884 },
    { id: "mqtt-3", protocol: "MQTT", name: "M1-Sensors", node: CELL_NODE, port: 1885 },
    { id: "mqtt-4", protocol: "MQTT", name: "Cell4-Energy", node: UTILITIES_NODE, port: 1886 },
    { id: "mqtt-5", protocol: "MQTT", name: "Cell4-PLC-B", node: CELL_NODE, port: 1887 },
    { id: "rest-1", protocol: "REST", name: "H1-Controller", node: CELL_NODE, port: 8080,
        base_path: "/oven" },
    { id: "rest-2", protocol: "REST", name: "Hall-Env", node: UTILITIES_NODE, port: 8081,
        base_path: "/env" },
];

export const TOPICS = {
    stream:     "cell4/r1/joints",
    plc:        "cell4/plc/state",
    sensors:    "cell4/m1/sensors",
    meter:      "cell4/energy/meter",
};

/* The PLC publishes on change, and at least this often. */
export const HEARTBEAT_MS = 5000;

export interface LiveStatus extends MockStatus {
    tweaks?:    any,
}

export interface RouteReply {
    status:     number,
    body:       any,
}

/* Routes the control server tries before its own. Undefined means the
 * route is not one of these. */
export type ControlRoutes = (method: string, url: string, body: string) =>
    Promise<RouteReply | undefined>;

function second (t: number) {
    return Math.floor(t / 1000) * 1000;
}

/* Call `fn` on every multiple of `period` ms of the epoch, with that
 * multiple. A late timer gets the boundary it was set for, and missed
 * boundaries are skipped. Returns a function that stops it. */
export function every (period: number, now: () => number, fn: (t: number) => void) {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const next = () => {
        const n = now();
        const at = Math.floor(n / period) * period + period;
        timer = setTimeout(() => {
            if (stopped) return;
            fn(at);
            next();
        }, at - n);
    };
    next();
    return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
    };
}

function seconds_of (v: any, what: string) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
    return n;
}

function number_of (v: any, what: string) {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${what} must be a number`);
    return n;
}

/* A fixture holding these events, so a rig mock can be built from it.
 * The 1 s length bounds how long a mock's `stop()` waits for its
 * replay loop. */
function fixture (conn: RigConnection, events: FixtureEvent[]): Fixture {
    return {
        meta: {
            format: "acs-driver-fixture", version: 1,
            name: conn.name, agent: conn.node, protocol: conn.protocol,
            payloadFormat: "JSON", delimiter: "", source: "synthetic",
            duration_ms: 1000, interval_ms: 1000, features: [],
            counts: {
                devices: 0, metrics: 0, read_metrics: 0, addresses: 0,
                events: events.length, bytes: 0,
            },
            findings: [],
        },
        connection: conn.connection,
        events,
    };
}

function rig_connection (spec: DemoMockSpec, port: number): RigConnection {
    const connection = spec.protocol == "OPC UA"
        ? { OPCUAConnDetails: { securityMode: "None", securityPolicy: "None", useCredentials: false } }
        : {};
    return {
        id: spec.id, protocol: spec.protocol, node: spec.node, name: spec.name,
        source: "demo cell4", port, base_path: spec.base_path,
        changes: [], connection,
    };
}

/* What every live mock shares: the wrapped mock, the tick loop and
 * freezing. */
export abstract class LiveMock implements Mock {
    readonly conn:  RigConnection
    plant:          DemoPlant
    abstract inner: Mock
    /* The tick period in ms, or 0 for a mock that only answers. */
    period = 0
    frozen = false
    running = false
    #stop_ticks?:   () => void

    constructor (plant: DemoPlant, conn: RigConnection) {
        this.plant = plant;
        this.conn = conn;
    }

    /* Push the model's values for time t. */
    abstract tick (t: number): void | Promise<void>

    /* Make the next tick send everything again. */
    async resync () {}

    async start () {
        await this.inner.start();
        this.running = true;
        await this.resync();
        if (this.plant.ticking && this.period && !this.#stop_ticks)
            this.#stop_ticks = every(this.period, this.plant.now, t => this.on_tick(t));
    }

    async stop () {
        this.#stop_ticks?.();
        this.#stop_ticks = undefined;
        this.running = false;
        await this.inner.stop();
    }

    async on_tick (t: number) {
        if (this.frozen || !this.running) return;
        try { await this.tick(t); }
        catch (e) { console.log("%s: %s", this.conn.id, e); }
    }

    freeze (on: boolean) {
        this.frozen = on;
        if (!on) this.resync()
            .catch(e => console.log("%s: resync: %s", this.conn.id, e));
    }

    drop (ms: number) {
        this.inner.drop!(ms);
    }

    async set (address: string, value: any) {
        await this.inner.set!(address, value);
    }

    /* Change how the mock behaves; see the subclasses. Every mock
     * takes `reset`. */
    tweak (body: any) {
        const keys = Object.keys(body ?? {}).filter(k => k != "reset");
        if (keys.length)
            throw new Error(`${this.conn.id} takes no tweak ${keys.join(", ")}`);
        if (body?.reset) this.reset();
    }

    reset () {}

    tweaks (): any { return undefined; }

    status (): LiveStatus {
        const tweaks = this.tweaks();
        return {
            ...this.inner.status(),
            frozen: this.frozen,
            ...(tweaks ? { tweaks } : {}),
        };
    }
}

/* An OPC UA server whose values come from the model alone. The
 * fixture's one event gives the nodes and is never replayed. */
class ModelOpcuaServer extends OpcuaMock {
    apply () {}
}

type Nodes = { [node_id: string]: OpcuaValue };

export class LiveOpcua extends LiveMock {
    inner:      ModelOpcuaServer
    period = 1000
    values:     (t: number, events: model.Events) => Nodes
    /* The value last set on each node. */
    cache:      Map<string, any> = new Map()

    constructor (plant: DemoPlant, conn: RigConnection,
        values: (t: number, events: model.Events) => Nodes)
    {
        super(plant, conn);
        this.values = values;
        const first = values(second(plant.now()), plant.events);
        this.inner = new ModelOpcuaServer(conn,
            fixture(conn, [{ t: 0, type: "opcua", values: first }]),
            { advertise: plant.advertise });
    }

    async tick (t: number) {
        for (const [id, v] of Object.entries(this.values(t, this.plant.events))) {
            if (this.cache.get(id) === v.value) continue;
            await this.inner.set(id, v.value);
            this.cache.set(id, v.value);
        }
    }

    async resync () {
        if (!this.running) return;
        this.cache.clear();
        await this.tick(second(this.plant.now()));
    }
}

export function robot_nodes (t: number, events: model.Events): Nodes {
    const r = model.robot(t, events);
    const nodes: Nodes = {};
    r.joints.forEach((q, n) =>
        nodes[`ns=2;s=R1.J${n + 1}.Pos`] = { dataType: "Double", value: q });
    nodes["ns=2;s=R1.Gripper.Closed"] = { dataType: "Boolean", value: r.gripper };
    nodes["ns=2;s=R1.Status"] = { dataType: "UInt16", value: r.status };
    nodes["ns=2;s=R1.TCP.Speed"] = { dataType: "Double", value: r.tcp_speed };
    return nodes;
}

export function cnc_nodes (t: number, events: model.Events): Nodes {
    const c = model.cnc(t, events);
    return {
        "ns=2;s=M1.Spindle.Speed":  { dataType: "Double", value: c.rpm },
        "ns=2;s=M1.Spindle.Load":   { dataType: "Double", value: c.load },
        "ns=2;s=M1.Mode":           { dataType: "Int32", value: c.mode },
        "ns=2;s=M1.Program":        { dataType: "Int32", value: c.program },
        "ns=2;s=M1.Parts":          { dataType: "UInt32", value: c.parts },
        "ns=2;s=M1.CycleComplete":  { dataType: "Boolean", value: c.cycle_complete },
    };
}

/* An MQTT broker that the wrapper publishes the model to. */
export abstract class LiveMqtt extends LiveMock {
    inner:  MqttMock
    topic:  string

    constructor (plant: DemoPlant, conn: RigConnection, topic: string) {
        super(plant, conn);
        this.topic = topic;
        this.inner = new MqttMock(conn, fixture(conn, []));
    }

    publish (payload: any) {
        return this.inner.send(this.topic, Buffer.from(JSON.stringify(payload)));
    }
}

/* R1-Stream: the robot's joints at 20 Hz, only while a capture or a
 * flicker is on. `offset` adds rad to every joint and `skew_ms` moves
 * every timestamp, for the preferred-source faults. */
export class StreamMock extends LiveMqtt {
    period = 50
    capture_until?: number
    flicker?:       { from: number, until: number, on_ms: number, off_ms: number }
    offset = 0
    skew_ms = 0

    constructor (plant: DemoPlant, conn: RigConnection) {
        super(plant, conn, TOPICS.stream);
    }

    publishing (t: number) {
        if (this.capture_until != undefined && t < this.capture_until) return true;
        const f = this.flicker;
        if (!f || t < f.from || t >= f.until) return false;
        return (t - f.from) % (f.on_ms + f.off_ms) < f.on_ms;
    }

    async tick (t: number) {
        if (!this.publishing(t)) return;
        const s = model.stream_sample(t, this.plant.events);
        await this.publish({
            q:          s.q.map(q => q + this.offset),
            gripper:    s.gripper,
            timestamp:  t + this.skew_ms,
        });
    }

    /* `capture` and `flicker` each set `offset` and `skew_ms` to the
     * values given with them, or to 0, so a clean capture is clean. */
    tweak (body: any) {
        body ??= {};
        const known = ["capture", "offset", "skew_ms", "flicker", "reset"];
        const bad = Object.keys(body).filter(k => !known.includes(k));
        if (bad.length) throw new Error(`${this.conn.id} takes no tweak ${bad.join(", ")}`);
        if (body.reset) this.reset();
        const now = this.plant.now();
        const starts = body.capture != undefined || body.flicker != undefined;
        if (starts || body.offset != undefined)
            this.offset = number_of(body.offset ?? 0, "offset");
        if (starts || body.skew_ms != undefined)
            this.skew_ms = number_of(body.skew_ms ?? 0, "skew_ms");
        if (body.capture != undefined)
            this.capture_until = now
                + 1000 * seconds_of(body.capture.seconds, "capture.seconds");
        if (body.flicker != undefined) {
            const f = body.flicker;
            this.flicker = {
                from:   now,
                until:  now + 1000 * seconds_of(f.seconds, "flicker.seconds"),
                on_ms:  seconds_of(f.on_ms, "flicker.on_ms"),
                off_ms: seconds_of(f.off_ms, "flicker.off_ms"),
            };
        }
    }

    reset () {
        this.capture_until = undefined;
        this.flicker = undefined;
        this.offset = 0;
        this.skew_ms = 0;
    }

    tweaks () {
        const iso = (t?: number) => t == undefined ? undefined : new Date(t).toISOString();
        return {
            capture_until:  iso(this.capture_until),
            flicker:        this.flicker && {
                ...this.flicker, from: iso(this.flicker.from), until: iso(this.flicker.until),
            },
            offset:         this.offset,
            skew_ms:        this.skew_ms,
        };
    }
}

/* Cell4-PLC and Cell4-PLC-B: the safety state on change, checked every
 * 100 ms, and every 5 s whether or not it changed. */
export class PlcMock extends LiveMqtt {
    period = 100
    last?:      string
    last_at = -Infinity

    constructor (plant: DemoPlant, conn: RigConnection) {
        super(plant, conn, TOPICS.plc);
    }

    async tick (t: number) {
        const state = model.plc(t, this.plant.events);
        const key = JSON.stringify(state);
        if (key == this.last && t - this.last_at < HEARTBEAT_MS) return;
        this.last = key;
        this.last_at = t;
        await this.publish({ ...state, timestamp: t });
    }

    async resync () {
        this.last = undefined;
        this.last_at = -Infinity;
    }
}

/* M1-Sensors at 2 Hz. */
export class SensorsMock extends LiveMqtt {
    period = 500

    constructor (plant: DemoPlant, conn: RigConnection) {
        super(plant, conn, TOPICS.sensors);
    }

    tick (t: number) {
        return this.publish(model.m1_sensors(t, this.plant.events));
    }
}

/* Cell4-Energy on every 5 s boundary, stamped with that boundary. */
export class MeterMock extends LiveMqtt {
    period = model.METER_MS

    constructor (plant: DemoPlant, conn: RigConnection) {
        super(plant, conn, TOPICS.meter);
    }

    tick (t: number) {
        return this.publish(model.meter_sample(t));
    }
}

type Route = (t: number, events: model.Events) => any;

/* A REST mock answering from the model at the time of each request.
 * `fail` makes one path return an error status for a while. */
export class LiveHttp extends LiveMock {
    inner:      HttpMock
    routes:     { [path: string]: Route }
    fails:      Map<string, { status: number, until: number }> = new Map()
    frozen_at?: number
    /* Bodies given by `set`, until a thaw. */
    bodies:     Map<string, string> = new Map()

    constructor (plant: DemoPlant, conn: RigConnection, routes: { [path: string]: Route }) {
        super(plant, conn);
        this.routes = routes;
        this.inner = new HttpMock(conn, fixture(conn, []), { live: p => this.answer(p) });
    }

    tick () {}

    answer (url: string): LiveResponse | undefined {
        const path = url.split("?")[0];
        const route = this.routes[path];
        if (!route) return;
        const now = this.plant.now();
        const json = (status: number, body: any) =>
            ({ status, content_type: "application/json", body: JSON.stringify(body) });
        const fail = this.fails.get(path);
        if (fail && now < fail.until)
            return json(fail.status, { error: "injected failure" });
        const set = this.bodies.get(path);
        if (set != undefined)
            return { status: 200, content_type: "application/json", body: set };
        return json(200, route(this.frozen_at ?? now, this.plant.events));
    }

    freeze (on: boolean) {
        this.frozen_at = on ? this.plant.now() : undefined;
        if (!on) this.bodies.clear();
        super.freeze(on);
    }

    async set (address: string, value: any) {
        const base = this.conn.base_path ?? "";
        const path = address.startsWith(base) && !this.routes[address]
            ? address.slice(base.length) : address;
        if (!this.routes[path]) throw new Error(`No path ${address}`);
        this.bodies.set(path, typeof value == "string" ? value : JSON.stringify(value));
    }

    tweak (body: any) {
        body ??= {};
        const bad = Object.keys(body).filter(k => k != "fail" && k != "reset");
        if (bad.length) throw new Error(`${this.conn.id} takes no tweak ${bad.join(", ")}`);
        if (body.reset) this.reset();
        if (body.fail != undefined) {
            const { path, status, seconds } = body.fail;
            if (!this.routes[path])
                throw new Error(`${this.conn.id} has no path ${path}; it has ${
                    Object.keys(this.routes).join(", ")}`);
            this.fails.set(path, {
                status: status == undefined ? 500 : number_of(status, "fail.status"),
                until:  this.plant.now() + 1000 * seconds_of(seconds ?? 30, "fail.seconds"),
            });
        }
    }

    reset () {
        this.fails.clear();
    }

    tweaks () {
        const now = this.plant.now();
        const fails = Object.fromEntries([...this.fails]
            .filter(([, f]) => f.until > now)
            .map(([p, f]) => [p, { status: f.status, until: new Date(f.until).toISOString() }]));
        return Object.keys(fails).length ? { fails } : undefined;
    }
}

export const OVEN_ROUTES: { [path: string]: Route } = {
    "/zones": (t, ev) => ({
        zones: model.oven(t, ev).zones.map((pv, n) => ({ zone: n + 1, pv })),
    }),
    "/status": (t, ev) => {
        const o = model.oven(t, ev);
        return { setpoint_c: o.setpoint_c, door_open: o.door_open, state_code: o.state_code };
    },
};

export const ENV_ROUTES: { [path: string]: Route } = {
    "/climate": t => model.hall_climate(t),
    "/air":     t => model.hall_air(t),
};

export interface PlantOpts {
    /* The host name the OPC UA servers put in their endpoint URLs. */
    advertise?: string,
    /* The clock; Date.now unless a test drives it. */
    now?:       () => number,
    /* Run the tick loops. A test can turn them off and call `tick`. */
    ticking?:   boolean,
    /* Ports by mock id, in place of those in DEMO_MOCKS. */
    ports?:     { [id: string]: number },
}

/* The demo plant: the event table and every mock. */
export class DemoPlant {
    events:     model.PlantEvent[] = []
    now:        () => number
    ticking:    boolean
    advertise?: string
    mocks:      LiveMock[]

    constructor (opts: PlantOpts = {}) {
        this.now = opts.now ?? Date.now;
        this.ticking = opts.ticking ?? true;
        this.advertise = opts.advertise;
        this.mocks = DEMO_MOCKS.map(spec =>
            this.make(spec, rig_connection(spec, opts.ports?.[spec.id] ?? spec.port)));
    }

    make (spec: DemoMockSpec, c: RigConnection): LiveMock {
        switch (spec.id) {
        case "opcua-1": return new LiveOpcua(this, c, robot_nodes);
        case "opcua-2": return new LiveOpcua(this, c, cnc_nodes);
        case "mqtt-1":  return new StreamMock(this, c);
        case "mqtt-2":
        case "mqtt-5":  return new PlcMock(this, c);
        case "mqtt-3":  return new SensorsMock(this, c);
        case "mqtt-4":  return new MeterMock(this, c);
        case "rest-1":  return new LiveHttp(this, c, OVEN_ROUTES);
        case "rest-2":  return new LiveHttp(this, c, ENV_ROUTES);
        }
        throw new Error(`No demo mock ${spec.id}`);
    }

    mock (id: string) {
        return this.mocks.find(m => m.conn.id == id);
    }

    /* Inject an event from now for `seconds`. */
    event (name: string, seconds: number): model.PlantEvent {
        if (!model.is_event_name(name))
            throw new Error(`No event ${name}; the events are ${model.EVENT_NAMES.join(", ")}`);
        const start = this.now();
        const ev = { event: name, start, end: start + 1000 * seconds_of(seconds, "seconds") };
        this.events.push(ev);
        return ev;
    }

    /* Start the mocks, or those in `only`. */
    async start (only?: string[]) {
        for (const m of this.mocks) {
            if (only && !only.includes(m.conn.id)) continue;
            await m.start();
            console.log("Started %s on port %d for %s/%s", m.conn.id, m.conn.port,
                m.conn.node, m.conn.name);
        }
    }

    async stop () {
        await Promise.all(this.mocks.map(m => m.stop().catch(() => {})));
    }
}

/* The demo's control routes. */
export function demo_routes (plant: DemoPlant): ControlRoutes {
    const event_json = (e: model.PlantEvent) => ({
        event: e.event,
        start: new Date(e.start).toISOString(),
        end: new Date(e.end).toISOString(),
    });
    return async (method, url, body) => {
        const parse = () => {
            try { return JSON.parse(body || "{}"); }
            catch { throw new Error("The body is not JSON"); }
        };
        try {
            const tweak = url.match(/^\/mocks\/([^/]+)\/tweak$/);
            if (tweak && method == "POST") {
                const m = plant.mock(tweak[1]);
                if (!m) return { status: 404, body: { error: "not found" } };
                const req = parse();
                console.log("Tweaking %s (%s): %s", m.conn.id, m.conn.name, JSON.stringify(req));
                m.tweak(req);
                return { status: 200, body: [m.status()] };
            }
            if (url == "/model" && method == "POST") {
                const req = parse();
                const ev = plant.event(req.event, req.seconds);
                console.log("Event %s for %d s", ev.event, (ev.end - ev.start) / 1000);
                return { status: 200, body: event_json(ev) };
            }
            if (url == "/model" && method == "GET") {
                const now = plant.now();
                return { status: 200, body: {
                    ...model.snapshot(now, plant.events),
                    events: plant.events.map(event_json),
                } };
            }
        }
        catch (e: any) {
            return { status: 400, body: { error: String(e?.message ?? e) } };
        }
        return undefined;
    };
}
