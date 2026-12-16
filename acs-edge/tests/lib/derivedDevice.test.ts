/*
 * ACS Edge Agent
 * A device with derived metrics: readings to the rule engine, results
 * and nulls published, births, outages, writes and reloads
 * Copyright 2026 University of Sheffield
 *
 * See sections 7 to 11 of docs/design/2026-12-01-derived-metrics-
 * design.md. Every test runs on a ManualClock, so none waits on real
 * time.
 */

import { input_id } from "@amrc-factoryplus/derived-metrics";

import { held_snapshots, input_value, prune_snapshots } from "../../lib/derived";
import { load_config } from "../../lib/edge-config";
import { Translator } from "../../lib/translator";
import { FakeBroker } from "../support/fakes";
import { ManualClock } from "../support/manual-clock";

const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";
const C3 = "c0000000-0000-4000-8000-000000000003";
const INSTANCE = "d0000000-0000-4000-8000-000000000001";

const ID: { [k: string]: string } = { [C1]: "ctl", [C2]: "plc", [C3]: "cam" };
const ALERT = (id: string) => `Alerts/Connection/${id}/Active`;

/* A rule as the origin map stores it. */
const rule = (r: object) => JSON.stringify(r);
const M = (metric: string) => ({ Metric: metric });

/* Tags of the example device. Speed and Done are read through C1 as
 * JSON, and B through C2 as a delimited string. */
const SPEED = { Name: "Speed", type: "Int32", method: "GET,SET", address: "s",
    path: "$.v", recordToDB: true, connection: C1 };
const DONE = { Name: "Done", type: "Boolean", method: "GET", address: "d",
    path: "$.v", recordToDB: true, connection: C1 };
const B = { Name: "B", type: "Int32", method: "GET", address: "a", path: "1",
    recordToDB: true, connection: C2 };
const derived = (name: string, type: string, r: object) =>
    ({ Name: name, type, method: "GET", recordToDB: true, derived: r });

const RPM = derived("Speed_RPM", "Double",
    { Kind: "Scale", Inputs: { x: M("Speed") }, Scale: 60 });
const SUM = derived("Sum", "Double",
    { Kind: "Formula", Inputs: { a: M("Speed"), b: M("B") }, Formula: "a + b",
        Trigger: { On: "Change", Wait: 100 } });
const PARTS = derived("Parts", "UInt32", { Kind: "Count", Inputs: { b: M("Done") } });

interface Opts {
    tags?:      any[],
    conns?:     string[],
    required?:  string[],
    pubInterval?: number,
    /* Overrides of C1's entry, for its payload format. */
    c1?:        any,
    device?:    string,
}

function config (opts: Opts = {}) {
    const conns = opts.conns ?? [C1, C2];
    return {
        version: 2,
        sparkplug: {},
        connections: [
            { uuid: C1, name: "Controller", connType: "Driver", driverId: ID[C1],
                DriverDetails: {}, pollInt: 1000, payloadFormat: "JSON", polled: true,
                ...opts.c1 },
            { uuid: C2, name: "PLC", connType: "Driver", driverId: ID[C2],
                DriverDetails: {}, pollInt: 2000, payloadFormat: "Delimited String",
                delimiter: ";", polled: true },
            { uuid: C3, name: "Camera", connType: "Driver", driverId: ID[C3],
                DriverDetails: {}, pollInt: 1000, payloadFormat: "JSON" },
        ],
        devices: [{
            deviceId: opts.device ?? "Robot", templates: [], pubInterval: opts.pubInterval ?? 0,
            connection: conns[0], connections: conns.slice(1),
            requiredConnections: opts.required ?? [],
            tags: [
                { Name: "Instance_UUID", type: "UUID", method: "", value: INSTANCE,
                    recordToDB: false },
                ...(opts.tags ?? [SPEED, B, RPM]).map(t => JSON.parse(JSON.stringify(t))),
            ],
        }],
    };
}

async function settle () {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

type Metric = { name: string, value: any, props?: any, ts?: any };
type Msg = { kind: string, device: string, metrics: Metric[] };

async function setup (opts: Opts = {}, clock = new ManualClock()) {
    const broker = new FakeBroker({ id: ID[C1] });
    Object.values(ID).forEach(id => broker.confirming.add(id));
    const sent: Msg[] = [];
    const copy = (ms: any[]) => ms.map(m => ({
        name: m.name, value: m.value, props: m.properties, ts: m.timestamp,
    }));
    const tr = new Translator({} as any, 100, broker.as_broker, clock);
    tr.sparkplugNode = {
        publishDBirth: (device: string, ms: any[]) => {
            sent.push({ kind: "DBIRTH", device, metrics: copy(ms) });
            return Promise.resolve();
        },
        publishDData: (device: string, ms: any[]) => {
            sent.push({ kind: "DDATA", device, metrics: copy(ms) });
        },
        publishDDeath: (device: string) => {
            sent.push({ kind: "DDEATH", device, metrics: [] });
        },
        stop: async () => {},
    } as any;
    (tr as any).broker.stop = async () => {};
    tr.runConfig(load_config(config(opts)));

    const name = opts.device ?? "Robot";
    const t = {
        tr, clock, broker, sent,
        dev: () => tr.devices[name],
        conn: (k: string) => tr.links.get(k)!.conn as any,
        async status (k: string, s: string) {
            broker.status(s, ID[k]);
            clock.advance(0);
            await settle();
        },
        async up (...ks: string[]) {
            for (const k of ks) {
                await t.status(k, "READY");
                await t.status(k, "UP");
            }
            clock.advance(100);
            await settle();
        },
        async data (k: string, addr: string, payload: string | Buffer, wait = 50) {
            const topic = t.conn(k).topics.get(addr);
            if (topic === undefined) throw new Error(`No topic for ${addr} on ${k}`);
            broker.send("data", topic, payload, ID[k]);
            clock.advance(wait);
            await settle();
        },
        kinds: () => sent.map(m => m.kind),
        last: (kind: string) => [...sent].reverse().find(m => m.kind == kind),
        value: (m: Msg | undefined, name: string) =>
            m?.metrics.find(x => x.name == name)?.value,
        has: (m: Msg | undefined, name: string) =>
            m?.metrics.some(x => x.name == name) ?? false,
        /* Every value published for a metric, in order. */
        values: (name: string) => sent.flatMap(m => m.metrics)
            .filter(x => x.name == name).map(x => x.value),
        clear: () => { sent.length = 0; broker.sent.length = 0; },
    };
    return t;
}

const js = (v: unknown) => JSON.stringify({ v });
const end = <T>(xs: T[]) => xs[xs.length - 1];

beforeEach(() => {
    /* Each test starts with no snapshots from another. */
    prune_snapshots();
    prune_snapshots();
});

describe("A device with a derived metric", () => {
    it("publishes the result with the reading that caused it", async () => {
        const t = await setup();
        await t.up(C1, C2);
        t.clear();
        await t.data(C1, "s", js(2));
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.sent[0].metrics.map(m => [m.name, m.value]))
            .toEqual([["Speed", 2], ["Speed_RPM", 120]]);
    });

    it("is in the birth with the properties derived and derivedRev", async () => {
        const t = await setup();
        await t.up(C1, C2);
        const birth = t.last("DBIRTH")!;
        const m = birth.metrics.find(x => x.name == "Speed_RPM")!;
        expect(m.value).toBeNull();
        expect(m.props.derived).toEqual({ type: "Boolean", value: true });
        expect(m.props.derivedRev.type).toBe("String");
        expect(m.props.derivedRev.value).toMatch(/^[0-9a-f]{12}$/);
        /* A read metric's properties are untouched. */
        const speed = birth.metrics.find(x => x.name == "Speed")!;
        expect(speed.props.derived).toBeUndefined();
    });

    it("does not count a reading that has not changed as a change, and still samples it", async () => {
        const t = await setup({ tags: [DONE, PARTS] });
        await t.up(C1, C2);
        await t.data(C1, "d", js(false));
        await t.data(C1, "d", js(true));
        await t.data(C1, "d", js(true));
        await t.data(C1, "d", js(false));
        await t.data(C1, "d", js(true));
        /* The birth's null, then the count from the first sample. */
        expect(t.values("Parts")).toEqual([null, 0, 1, 2]);
    });

    it("gives a device with no rules no engine", async () => {
        const t = await setup({ tags: [SPEED] });
        await t.up(C1);
        expect((t.dev() as any).publishedMetrics).toBe(t.dev()._metrics.array);
    });
});

describe("Each payload format", () => {
    interface Row {
        format: string, delimiter?: string, type: string, path: string,
        payload: string | Buffer, expect: number,
    }
    const rows: Row[] = [
        { format: "JSON", type: "Int32", path: "$.v", payload: js(2), expect: 120 },
        { format: "Delimited String", delimiter: ";", type: "Int32", path: "1",
            payload: "0;2", expect: 120 },
        { format: "XML", type: "Int32", path: "/r/v/text()",
            payload: "<r><v>2</v></r>", expect: 120 },
        { format: "Buffer", type: "UInt8", path: "1",
            payload: Buffer.from([9, 2, 0, 0]), expect: 120 },
        { format: "JSON (Batched)", type: "Int32", path: "$.v",
            payload: JSON.stringify([{ v: 1 }, { v: 2 }]), expect: 120 },
    ];
    it.each(rows)("$format gives its reading to the rule", async row => {
        const t = await setup({
            conns: [C1],
            c1: { payloadFormat: row.format, delimiter: row.delimiter },
            tags: [{ ...SPEED, type: row.type, path: row.path }, RPM],
        });
        await t.up(C1);
        t.clear();
        await t.data(C1, "s", row.payload);
        expect(end(t.values("Speed_RPM"))).toBe(row.expect);
    });

    it("JSON (Batched) gives the rule every item, each with its timestamp", async () => {
        const T = Date.UTC(2026, 0, 1);
        const t = await setup({
            conns: [C1],
            c1: { payloadFormat: "JSON (Batched)" },
            tags: [DONE, PARTS],
        });
        await t.up(C1);
        await t.data(C1, "d", JSON.stringify([
            { v: false, timestamp: T + 1 }, { v: true, timestamp: T + 2 },
            { v: false, timestamp: T + 3 }, { v: true, timestamp: T + 4 },
        ]));
        expect(end(t.values("Parts"))).toBe(2);
        const last = t.sent.flatMap(m => m.metrics).filter(m => m.name == "Parts").pop()!;
        expect(Number(last.ts)).toBe(T + 4);
    });
});

describe("A publish interval", () => {
    it("holds the result with the reading until the interval", async () => {
        const t = await setup({ pubInterval: 1000 });
        await t.up(C1, C2);
        t.clear();
        await t.data(C1, "s", js(3));
        expect(t.kinds()).toEqual([]);
        t.clock.advance(1000);
        await settle();
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.value(t.sent[0], "Speed")).toBe(3);
        expect(t.value(t.sent[0], "Speed_RPM")).toBe(180);
    });
});

describe("A direct read", () => {
    const direct = (addr: string, path: string, conn?: string) =>
        derived("Temp_F", "Double", {
            Kind: "Scale", Scale: 1.8, Offset: 32,
            Inputs: { c: { Address: addr, Path: path, Type: "Double",
                ...(conn ? { Connection: conn } : {}) } },
        });

    it("feeds its rule and is never published", async () => {
        const t = await setup({ tags: [SPEED, direct("t", "$.v")] });
        await t.up(C1, C2);
        const birth = t.last("DBIRTH")!;
        expect(birth.metrics.some(m => m.name.startsWith("direct:"))).toBe(false);
        t.clear();
        await t.data(C1, "t", js(100));
        expect(t.sent.map(m => m.metrics.map(x => [x.name, x.value])))
            .toEqual([[["Temp_F", 212]]]);
    });

    it("reads through the connection it names", async () => {
        const t = await setup({ tags: [SPEED, B, direct("t", "2", C2)] });
        await t.up(C1, C2);
        await t.data(C2, "t", "0;0;10");
        expect(t.values("Temp_F")).toEqual([null, 50]);
    });

    it("can read the empty address a UDP driver delivers to", async () => {
        const t = await setup({ conns: [C1], tags: [direct("", "$.v")] });
        await t.up(C1);
        await t.data(C1, "", js(0));
        expect(end(t.values("Temp_F"))).toBe(32);
    });

    it("on a connection not in the config is invalid, and its rule null", async () => {
        const t = await setup({ conns: [C1], tags: [SPEED, direct("t", "$.v", C3)] });
        await t.up(C1);
        expect(t.value(t.last("DBIRTH"), "Temp_F")).toBeNull();
    });
});

describe("A rule the device can't run", () => {
    it("is null in the birth, and the others run", async () => {
        const t = await setup({ tags: [SPEED, RPM,
            derived("Bad", "Double", { Kind: "Scale", Inputs: { x: M("Nothing") } }),
            derived("Own", "Double", { Kind: "Scale",
                Inputs: { x: M("Device Control/Polling Interval") } }),
            derived("Chain", "Double", { Kind: "Scale", Inputs: { x: M("Speed_RPM") } }),
            derived("Broken", "Double", "{not json" as any),
        ] });
        await t.up(C1);
        const birth = t.last("DBIRTH")!;
        for (const n of ["Bad", "Own", "Chain", "Broken"])
            expect([n, t.value(birth, n)]).toEqual([n, null]);
        await t.data(C1, "s", js(1));
        expect(end(t.values("Speed_RPM"))).toBe(60);
        for (const n of ["Bad", "Own", "Chain", "Broken"])
            expect(t.values(n)).toEqual([null]);
    });
});

describe("A write", () => {
    it("to a derived metric is refused and logged once", async () => {
        const t = await setup();
        await t.up(C1, C2);
        t.clear();
        const log = jest.spyOn(console, "log").mockImplementation(() => {});
        const cmd = { name: "Speed_RPM", value: 5, type: "Double" };
        t.dev()._handleDCmd({ metrics: [cmd] } as any);
        t.dev()._handleDCmd({ metrics: [cmd] } as any);
        await settle();
        const refusals = log.mock.calls.filter(c => String(c[0]).includes("is refused"));
        log.mockRestore();
        expect(t.broker.writes()).toEqual([]);
        expect(refusals).toHaveLength(1);
    });

    it("to an input gives the rule the written value", async () => {
        const t = await setup();
        await t.up(C1, C2);
        t.clear();
        t.dev()._handleDCmd({ metrics: [{ name: "Speed", value: 4, type: "Int32" }] } as any);
        t.clock.advance(0);
        await settle();
        /* The driver confirms the write. */
        const ws = t.broker.writes(ID[C1]);
        expect(ws.map((w: any) => [w.addr, w.value])).toEqual([["s", 4]]);
        t.broker.send("result", ws[0].id, "", ID[C1]);
        t.clock.advance(0);
        await settle();
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(end(t.values("Speed_RPM"))).toBe(240);
    });
});

/* Section 11.1 of the design. Sum adds Speed, read through C1, and B,
 * read through C2. */
describe("Connections that go down", () => {
    async function running (opts: Opts = {}) {
        const t = await setup({ tags: [SPEED, B, SUM], ...opts });
        await t.up(C1, C2);
        await t.data(C1, "s", js(5));
        await t.data(C2, "a", "0;7", 100);
        t.clear();
        return t;
    }

    interface Row { event: string, down: string, alert: string, read: string }
    const rows: Row[] = [
        { event: "The first connection goes down", down: C1, alert: "ctl", read: "Speed" },
        { event: "The second connection goes down", down: C2, alert: "plc", read: "B" },
    ];
    it.each(rows)("$event: its metrics and the rule publish one null with the alert", async row => {
        const t = await running();
        expect(t.values("Sum")).toEqual([]);
        await t.status(row.down, "DOWN");
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.value(t.sent[0], row.read)).toBeNull();
        expect(t.value(t.sent[0], "Sum")).toBeNull();
        expect(t.value(t.sent[0], ALERT(row.alert))).toBe(true);

        /* A second report of the outage publishes nothing more. */
        t.clear();
        await t.status(row.down, "ERR");
        t.clock.advance(5_000);
        await settle();
        expect(t.values("Sum")).toEqual([]);
    });

    it.each(rows)("$event and comes back: the rule has a value at the next reading", async row => {
        const t = await running();
        await t.status(row.down, "DOWN");
        await t.up(row.down);
        t.clear();
        if (row.down == C1) await t.data(C1, "s", js(5), 200);
        else await t.data(C2, "a", "0;7", 200);
        /* The same value as before the null is published again. */
        expect(t.values("Sum")).toEqual([12]);
    });

    it("a dead device publishes nothing while another connection delivers, and is born with current results", async () => {
        const t = await running({ required: [C1] });
        await t.status(C1, "DOWN");
        expect(t.kinds()).toEqual(["DDEATH"]);
        t.clear();
        await t.data(C2, "a", "0;9", 1_000);
        t.clock.advance(10_000);
        await settle();
        expect(t.kinds()).toEqual([]);

        await t.up(C1);
        expect(t.kinds()).toEqual(["DBIRTH"]);
        /* The stateless rule is calculated again from the reading the
         * paused engine took. */
        expect(t.value(t.sent[0], "Sum")).toBe(14);
        expect(t.value(t.sent[0], "B")).toBe(9);
    });

    it("a birth while a connection is down carries the rule as null", async () => {
        const t = await setup({ tags: [SPEED, B, SUM] });
        await t.status(C2, "DOWN");
        await t.up(C1);
        await t.data(C1, "s", js(5), 200);
        const birth = t.last("DBIRTH")!;
        expect(t.value(birth, "Sum")).toBeNull();
        expect(t.value(birth, ALERT("plc"))).toBe(true);
        /* The birth's null is not sent again. */
        expect(t.values("Sum")).toEqual([null]);
    });

    it("a stateful rule keeps its count through a death, and the birth carries it", async () => {
        const t = await setup({ tags: [DONE, PARTS], conns: [C1] });
        await t.up(C1);
        await t.data(C1, "d", js(false));
        await t.data(C1, "d", js(true));
        expect(end(t.values("Parts"))).toBe(1);
        await t.status(C1, "DOWN");
        await t.up(C1);
        await t.data(C1, "d", js(true));
        /* The birth carries the count, the input has its value again. */
        expect(t.value(t.last("DBIRTH"), "Parts")).toBe(1);
    });
});

/* Section 11 of the design, the rows that happen inside one process. */
describe("A config reload", () => {
    async function counted (opts: Opts) {
        const t = await setup(opts);
        await t.up(...(opts.conns ?? [C1, C2]));
        await t.data(C1, "d", js(false));
        await t.data(C1, "d", js(true));
        await t.data(C1, "d", js(false));
        await t.data(C1, "d", js(true));
        expect(end(t.values("Parts"))).toBe(2);
        await t.tr.stop();
        await settle();
        return t;
    }
    const OTHER = { Name: "Other", type: "Int32", method: "GET", address: "o",
        path: "$.v", recordToDB: true, connection: C1 };
    const base: Opts = { tags: [DONE, PARTS, SPEED] };

    interface Row { event: string, after: Opts, carried: boolean }
    const rows: Row[] = [
        { event: "Another metric is edited", carried: true,
            after: { tags: [DONE, PARTS, SPEED, OTHER] } },
        { event: "This metric's rule is edited", carried: false,
            after: { tags: [DONE, SPEED,
                derived("Parts", "UInt32", { Kind: "Count", Inputs: { done: M("Done") } })] } },
        { event: "An input's metric moves to another connection", carried: false,
            after: { tags: [{ ...DONE, connection: C2, path: "2" }, PARTS, SPEED] } },
        { event: "A connection the rule does not use is added to the device", carried: true,
            after: { tags: [DONE, PARTS, SPEED], conns: [C1, C2, C3] } },
        { event: "The device is renamed", carried: false,
            after: { tags: [DONE, PARTS, SPEED], device: "Robot_2" } },
    ];
    it.each(rows)("$event: the count is kept when carried=$carried", async row => {
        await counted(base);
        /* The new agent, as app.ts makes one after a reload. */
        const u = await setup(row.after);
        await u.up(...(row.after.conns ?? [C1, C2]));
        const birth = u.last("DBIRTH")!;
        expect(birth.device).toBe(row.after.device ?? "Robot");
        expect(u.value(birth, "Parts")).toBe(row.carried ? 2 : null);
    });

    it("keeps the snapshots over a start with no config, as before a late secret", async () => {
        await counted(base);
        const empty = new Translator({} as any, 100, new FakeBroker().as_broker, new ManualClock());
        empty.sparkplugNode = { stop: async () => {} } as any;
        empty.runConfig(load_config(null));
        expect(held_snapshots().has("Robot")).toBe(true);

        const u = await setup(base);
        await u.up(C1, C2);
        expect(u.value(u.last("DBIRTH"), "Parts")).toBe(2);
    });

    it("drops the snapshots of a device that is gone after a valid config", async () => {
        await counted(base);
        await setup({ ...base, device: "Other_Robot" });
        expect(held_snapshots().has("Robot")).toBe(false);
    });

    it("carries an input's value, so a rule over a quiet source has a value at once", async () => {
        const t = await setup({ tags: [SPEED, B, SUM] });
        await t.up(C1, C2);
        await t.data(C1, "s", js(5));
        await t.data(C2, "a", "0;7", 200);
        await t.tr.stop();
        await settle();

        const u = await setup({ tags: [SPEED, B, SUM] });
        await u.up(C1, C2);
        expect(u.value(u.last("DBIRTH"), "Sum")).toBe(12);
    });
});

/* Section 7.1: a reading becomes the input's declared type as the
 * encoder would publish it. */
describe("input_value", () => {
    const rows: [string, unknown, string, unknown][] = [
        ["a Boolean from true", true, "Boolean", { value: true }],
        ["a Boolean from 1", 1, "Boolean", { value: true }],
        ["a Boolean from \"false\"", "false", "Boolean", { value: false }],
        ["a Boolean from \"maybe\" is an error", "maybe", "Boolean", { error: "\"maybe\" is not a Boolean" }],
        ["a Double from \"2.5\"", "2.5", "Double", { value: 2.5 }],
        ["a Double from \"x\" is an error", "x", "Double", { error: "\"x\" is not a finite number" }],
        ["an Int64 from a big string", "9007199254740993", "Int64", { value: 9007199254740993n }],
        ["a String from 3", 3, "String", { value: "3" }],
        ["an object is an error for a String", {}, "String", { error: "the value is not a string" }],
        ["null is no reading", null, "Double", undefined],
        ["an empty string is no reading", "", "Double", undefined],
    ];
    it.each(rows)("%s", (_, raw, type, out) => {
        expect(input_value(raw, type)).toEqual(out);
    });
});

describe("Direct reads of one address in two byte orders", () => {
    it("are read separately, each in its own byte order", async () => {
        const read = (name: string, type: string) => derived(name, "Double",
            { Kind: "Scale", Scale: 1, Inputs: { x: { Address: "s", Path: "0", Type: type } } });
        const t = await setup({ c1: { payloadFormat: "Buffer" },
            tags: [{ ...SPEED, type: "UInt16LE", path: "0" },
                read("Little", "UInt16LE"), read("Big", "UInt16BE")] });
        await t.up(C1, C2);
        t.clear();
        await t.data(C1, "s", Buffer.from([0x01, 0x02]));
        expect(end(t.values("Little"))).toBe(0x0201);
        expect(end(t.values("Big"))).toBe(0x0102);
    });
});

describe("The engine's id of a direct read", () => {
    it("is shared by two rules that read the same address the same way", () => {
        const a = { Address: "t", Path: "$.v", Type: "Double" };
        expect(input_id(a)).toBe(input_id({ ...a }));
    });
});
