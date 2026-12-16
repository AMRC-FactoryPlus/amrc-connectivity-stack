/*
 * ACS Edge Agent
 * A device that reads through several connections: routing, the state
 * of each connection, the alive rule, nulls, alerts and writes
 * Copyright 2026 University of Sheffield
 *
 * See sections 7 and 8 of
 * docs/design/2026-12-01-multiple-connections-design.md.
 */

import { load_config } from "../../lib/edge-config";
import { Translator } from "../../lib/translator";
import * as UUIDs from "../../lib/uuids";
import { FakeBroker } from "../support/fakes";
import { ManualClock } from "../support/manual-clock";

const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";
const C3 = "c0000000-0000-4000-8000-000000000003";
const INSTANCE = "d0000000-0000-4000-8000-000000000001";

/* Each connection's driver id, and so its alert's name. */
const ID: { [k: string]: string } = { [C1]: "ctl", [C2]: "plc", [C3]: "cam" };

const ALERT = (id: string) => `Alerts/Connection/${id}/Active`;

interface Opts {
    /* The device's connections, first first. */
    conns?:     string[],
    required?:  string[],
    /* Connections the device lists but reads nothing through. */
    idle?:      string[],
}

/* A config with three connections: C1 sends JSON, C2 a delimited
 * string and C3 JSON. The device reads address "a" through each
 * connection it is given, into its own metric. */
function config (opts: Opts = {}) {
    const conns = opts.conns ?? [C1, C2];
    const idle = opts.idle ?? [];
    const tag = (k: string) => k == C2
        ? { Name: "B", type: "Int32", method: "GET", address: "a", path: "1",
            recordToDB: true, connection: C2 }
        : { Name: k == C1 ? "A" : "C", type: "Int32", method: "GET", address: "a",
            path: "$.v", recordToDB: true, connection: k };
    return {
        version: 2,
        sparkplug: {},
        connections: [
            { uuid: C1, name: "Controller", connType: "Driver", driverId: ID[C1],
                DriverDetails: {}, pollInt: 1000, payloadFormat: "JSON" },
            { uuid: C2, name: "PLC", connType: "Driver", driverId: ID[C2],
                DriverDetails: {}, pollInt: 2000, payloadFormat: "Delimited String",
                delimiter: ";" },
            { uuid: C3, name: "Camera", connType: "Driver", driverId: ID[C3],
                DriverDetails: {}, pollInt: 1000, payloadFormat: "JSON" },
        ],
        devices: [{
            deviceId: "Robot", templates: [], pubInterval: 0,
            connection: conns[0], connections: conns.slice(1),
            requiredConnections: opts.required ?? [],
            tags: [
                { Name: "Instance_UUID", type: "UUID", method: "", value: INSTANCE,
                    recordToDB: false },
                { Name: "Speed", type: "Int32", method: "GET,SET", address: "s",
                    path: "$.v", recordToDB: true, connection: conns[0] },
                ...conns.filter(k => !idle.includes(k)).map(tag),
            ],
        }],
    };
}

/* Let the births' promises settle. */
async function settle () {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

type Msg = { kind: string, device: string, metrics: { name: string, value: any, props?: any }[] };

async function setup (opts: Opts & { confirms?: boolean } = {}) {
    const clock = new ManualClock();
    const broker = new FakeBroker({ id: ID[C1] });
    if (opts.confirms)
        Object.values(ID).forEach(id => broker.confirming.add(id));
    const sent: Msg[] = [];
    const copy = (ms: any[]) => ms.map(m => ({
        name: m.name, value: m.value, props: m.properties,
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

    const t = {
        tr, clock, broker, sent,
        dev: () => tr.devices["Robot"],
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
            /* The device subscribes on its ready timer. */
            clock.advance(100);
            await settle();
        },
        /* A driver sends a payload for an address. */
        async data (k: string, addr: string, payload: string) {
            const topic = t.conn(k).topics.get(addr);
            if (topic === undefined) throw new Error(`No topic for ${addr} on ${k}`);
            broker.send("data", topic, payload, ID[k]);
            clock.advance(50);
            await settle();
        },
        kinds: () => sent.map(m => m.kind),
        last: (kind: string) => [...sent].reverse().find(m => m.kind == kind),
        value: (m: Msg | undefined, name: string) =>
            m?.metrics.find(x => x.name == name)?.value,
        polls: (k: string) => broker.polls(ID[k]).length,
        clear: () => { sent.length = 0; broker.sent.length = 0; },
    };
    return t;
}

beforeAll(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterAll(() => jest.restoreAllMocks());

describe("Routing by connection", () => {
    it("gives each reading of one address string to the metric on its own connection, decoded with its own format", async () => {
        const t = await setup();
        await t.up(C1, C2);
        t.clear();

        await t.data(C1, "a", JSON.stringify({ v: 5 }));
        expect(t.sent).toHaveLength(1);
        expect(t.sent[0].metrics.map(m => [m.name, m.value])).toEqual([["A", 5]]);

        await t.data(C2, "a", "9;7");
        expect(t.sent).toHaveLength(2);
        expect(t.sent[1].metrics.map(m => [m.name, m.value])).toEqual([["B", 7]]);

        expect(t.value(t.last("DDATA"), "A")).toBeUndefined();
        expect(t.dev()._metrics.getByName("A").value).toBe(5);
        expect(t.dev()._metrics.getByName("B").value).toBe(7);
    });

    it("subscribes on each connection with only its own addresses and its own poll interval", async () => {
        const t = await setup();
        await t.up(C1, C2);
        expect([...t.conn(C1).topics.keys()].sort()).toEqual(["a", "s"]);
        expect([...t.conn(C2).topics.keys()]).toEqual(["a"]);
        expect(t.conn(C1).groups.get("Robot").poll).toBe(1000);
        expect(t.conn(C2).groups.get("Robot").poll).toBe(2000);
    });

    it("says in the birth which connection each read metric is on", async () => {
        const t = await setup();
        await t.up(C1, C2);
        const birth = t.last("DBIRTH")!;
        const conn = (n: string) => birth.metrics.find(m => m.name == n)?.props?.connection?.value;
        expect(conn("A")).toBe(C1);
        expect(conn("B")).toBe(C2);
        expect(conn("Speed")).toBe(C1);
        expect(conn("Instance_UUID")).toBeUndefined();
    });
});

/* Section 8.2 of the design, one case per row. Each case starts the
 * device, puts its connections in the row's state, then makes the
 * row's event happen. */
describe("When a device is alive", () => {
    type Row = {
        device: string, event: string, result: string,
        opts: Opts,
        before: (t: any) => Promise<void>,
        event_fn: (t: any) => Promise<void>,
        expect_fn: (t: any) => void,
    };
    const one: Opts = { conns: [C1] };
    const two: Opts = { conns: [C1, C2] };
    const req: Opts = { conns: [C1, C2], required: [C1] };

    const rows: Row[] = [
        { device: "One connection", event: "It goes down", result: "DDEATH, as today",
            opts: one, before: t => t.up(C1),
            event_fn: t => t.status(C1, "DOWN"),
            expect_fn: t => expect(t.kinds()).toEqual(["DDEATH"]) },
        { device: "One connection", event: "It comes back", result: "DBIRTH, as today",
            opts: one, before: async t => { await t.up(C1); await t.status(C1, "DOWN"); },
            event_fn: t => t.status(C1, "UP"),
            expect_fn: t => expect(t.kinds()).toEqual(["DBIRTH"]) },
        { device: "Two optional connections", event: "One goes down",
            result: "Stays alive (sections 8.3 and 8.4)",
            opts: two, before: t => t.up(C1, C2),
            event_fn: t => t.status(C2, "DOWN"),
            expect_fn: t => expect(t.kinds()).toEqual(["DDATA"]) },
        { device: "Two optional connections", event: "The second goes down too",
            result: "DDEATH",
            opts: two, before: async t => { await t.up(C1, C2); await t.status(C2, "DOWN"); },
            event_fn: t => t.status(C1, "DOWN"),
            expect_fn: t => expect(t.kinds()).toEqual(["DDEATH"]) },
        { device: "Two optional connections, both down", event: "One comes back",
            result: "DBIRTH",
            opts: two, before: async t => {
                await t.up(C1, C2);
                await t.status(C2, "DOWN");
                await t.status(C1, "DOWN");
            },
            event_fn: t => t.status(C2, "UP"),
            expect_fn: t => expect(t.kinds()).toEqual(["DBIRTH"]) },
        { device: "One required, one optional", event: "The optional one goes down",
            result: "Stays alive",
            opts: req, before: t => t.up(C1, C2),
            event_fn: t => t.status(C2, "DOWN"),
            expect_fn: t => expect(t.kinds()).toEqual(["DDATA"]) },
        { device: "One required, one optional", event: "The required one goes down",
            result: "DDEATH, while the optional one is still up",
            opts: req, before: t => t.up(C1, C2),
            event_fn: t => t.status(C1, "DOWN"),
            expect_fn: t => {
                expect(t.kinds()).toEqual(["DDEATH"]);
                expect(t.dev().connectionStates[C2]).toBe("up");
            } },
        { device: "One required, one optional, required down",
            event: "The required one comes back", result: "DBIRTH",
            opts: req, before: async t => { await t.up(C1, C2); await t.status(C1, "DOWN"); },
            event_fn: t => t.status(C1, "UP"),
            expect_fn: t => expect(t.kinds()).toEqual(["DBIRTH"]) },
        { device: "Two optional connections, after a start",
            event: "One reports up, the other has not reported",
            result: "DBIRTH. The other connection's metrics follow when it reports (section 8.3)",
            opts: two, before: async () => {},
            event_fn: async t => {
                await t.up(C1);
                expect(t.kinds()).toEqual(["DBIRTH"]);
                expect(t.dev().connectionStates[C2]).toBe("starting");
                t.clear();
                await t.up(C2);
                await t.data(C2, "a", "0;3");
            },
            expect_fn: t => {
                expect(t.kinds()).toEqual(["DDATA"]);
                expect(t.polls(C2)).toBe(1);
                expect(t.value(t.last("DDATA"), "B")).toBe(3);
            } },
        { device: "One required, one optional, after a start",
            event: "The optional one reports up, the required one has not reported",
            result: "No birth until the required one is up",
            opts: req, before: async () => {},
            event_fn: async t => {
                await t.up(C2);
                expect(t.kinds()).toEqual([]);
                await t.up(C1);
            },
            expect_fn: t => expect(t.kinds()).toEqual(["DBIRTH"]) },
    ];

    it("has a case for every row of the table", () => {
        expect(rows).toHaveLength(10);
    });

    it.each(rows.map(r => [`${r.device}: ${r.event}: ${r.result}`, r] as [string, Row]))(
        "%s", async (_, row) => {
            const t = await setup(row.opts);
            await row.before(t);
            t.clear();
            await row.event_fn(t);
            row.expect_fn(t);
        });

    it("a device with one connection behaves the same whether it is required or optional", async () => {
        for (const required of [[], [C1]]) {
            const t = await setup({ conns: [C1], required });
            await t.up(C1);
            await t.status(C1, "DOWN");
            await t.status(C1, "UP");
            expect(t.kinds()).toEqual(["DBIRTH", "DDEATH", "DBIRTH"]);
        }
    });

    it("a driver that leaves UP for READY gives a death", async () => {
        const t = await setup({ conns: [C1] });
        await t.up(C1);
        t.clear();
        await t.status(C1, "READY");
        expect(t.kinds()).toEqual(["DDEATH"]);
    });

    it("a device that lists a connection it reads nothing through ignores that connection", async () => {
        const t = await setup({ conns: [C1, C3], idle: [C3] });
        await t.up(C1);
        expect(t.kinds()).toEqual(["DBIRTH"]);
        await t.up(C3);
        await t.status(C3, "DOWN");
        expect(t.kinds()).toEqual(["DBIRTH"]);
        expect(t.last("DBIRTH")!.metrics.some(m => m.name.startsWith("Alerts/"))).toBe(false);
    });
});

describe("A connection after a start", () => {
    it("is starting until it reports, and down 30 seconds after with no report", async () => {
        const t = await setup();
        await t.up(C1);
        expect(t.dev().connectionStates).toEqual({ [C1]: "up", [C2]: "starting" });
        expect(t.value(t.last("DBIRTH"), ALERT("plc"))).toBe(false);
        t.clear();

        t.clock.advance(29_000);
        await settle();
        expect(t.sent).toEqual([]);

        t.clock.advance(1_000);
        await settle();
        expect(t.dev().connectionStates[C2]).toBe("down");
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.value(t.sent[0], "B")).toBeNull();
        expect(t.value(t.sent[0], ALERT("plc"))).toBe(true);
    });

    it("gives one birth for connections reporting seconds apart, with no null and no alert", async () => {
        const t = await setup();
        await t.up(C1);
        t.clock.advance(4_000);
        await t.up(C2);
        expect(t.kinds()).toEqual(["DBIRTH"]);
        const birth = t.sent[0];
        expect(t.value(birth, ALERT("ctl"))).toBe(false);
        expect(t.value(birth, ALERT("plc"))).toBe(false);
    });

    it("takes the start time from CONNECTION_START_TIMEOUT_MS", async () => {
        process.env.CONNECTION_START_TIMEOUT_MS = "5000";
        try {
            const t = await setup();
            expect(t.tr.startTimeout).toBe(5000);
            await t.up(C1);
            t.clock.advance(5_000);
            await settle();
            expect(t.dev().connectionStates[C2]).toBe("down");
        }
        finally {
            delete process.env.CONNECTION_START_TIMEOUT_MS;
        }
    });
});

describe("A reload", () => {
    it("gives one death and one birth per device, with no null burst and no alert", async () => {
        const t = await setup();
        await t.up(C1, C2);
        await t.data(C1, "a", JSON.stringify({ v: 1 }));
        t.clear();

        await t.tr.stop();
        await settle();
        expect(t.kinds()).toEqual(["DDEATH"]);

        /* The new agent, as app.ts makes one after a reload. */
        const u = await setup();
        await u.up(C1);
        u.clock.advance(2_000);
        await u.up(C2);
        expect(u.kinds()).toEqual(["DBIRTH"]);
        expect(u.value(u.sent[0], ALERT("plc"))).toBe(false);
    });
});

describe("The metrics of a connection that is down", () => {
    async function running () {
        const t = await setup();
        await t.up(C1, C2);
        await t.data(C1, "a", JSON.stringify({ v: 5 }));
        await t.data(C2, "a", "0;7");
        t.clear();
        return t;
    }

    it("are published once as null, with the alert, in one data message", async () => {
        const t = await running();
        await t.status(C2, "DOWN");
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.sent[0].metrics.map(m => [m.name, m.value]))
            .toEqual([["B", null], [ALERT("plc"), true]]);

        await t.status(C2, "ERR");
        expect(t.kinds()).toEqual(["DDATA"]);
    });

    it("are polled once when the connection returns, with no rebirth", async () => {
        const t = await running();
        await t.status(C2, "DOWN");
        t.clear();

        await t.status(C2, "READY");
        await t.status(C2, "UP");
        expect(t.polls(C2)).toBe(1);
        expect(t.polls(C1)).toBe(0);
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.sent[0].metrics.map(m => [m.name, m.value])).toEqual([[ALERT("plc"), false]]);

        await t.data(C2, "a", "0;8");
        expect(t.kinds()).toEqual(["DDATA", "DDATA"]);
        expect(t.value(t.last("DDATA"), "B")).toBe(8);
    });

    it("are null in a birth while their connection is down", async () => {
        const t = await running();
        await t.status(C2, "DOWN");
        await t.status(C1, "DOWN");
        t.clear();

        await t.status(C1, "UP");
        expect(t.kinds()).toEqual(["DBIRTH"]);
        const birth = t.sent[0];
        expect(t.value(birth, "A")).toBe(5);
        expect(t.value(birth, "B")).toBeNull();
        expect(t.value(birth, ALERT("plc"))).toBe(true);
        expect(t.value(birth, ALERT("ctl"))).toBe(false);
    });

    it("keep readings from a connection that is up while the device is dead", async () => {
        const t = await setup({ conns: [C1, C2], required: [C2] });
        await t.up(C1, C2);
        await t.status(C2, "DOWN");
        t.clear();

        await t.data(C1, "a", JSON.stringify({ v: 42 }));
        expect(t.sent).toEqual([]);
        await t.status(C2, "UP");
        expect(t.kinds()).toEqual(["DBIRTH"]);
        expect(t.value(t.sent[0], "A")).toBe(42);
    });
});

describe("The connection alert", () => {
    it("is an Alert schema instance per active connection, unique to the device", async () => {
        const t = await setup();
        await t.up(C1, C2);
        const birth = t.last("DBIRTH")!;
        const v = (n: string) => t.value(birth, n);
        for (const id of ["ctl", "plc"]) {
            expect(v(`Alerts/Connection/${id}/Schema_UUID`)).toBe(UUIDs.Schema.Alert);
            expect(v(`Alerts/Connection/${id}/Type`)).toBe(UUIDs.Alert.DeviceConnection);
            expect(v(`Alerts/Connection/${id}/Active`)).toBe(false);
        }
        const a = v("Alerts/Connection/ctl/Instance_UUID");
        const b = v("Alerts/Connection/plc/Instance_UUID");
        expect(a).toMatch(/^[0-9a-f-]{36}$/);
        expect(a).not.toBe(b);
    });

    it("is not published by a device with one connection", async () => {
        const t = await setup({ conns: [C1] });
        await t.up(C1);
        expect(t.last("DBIRTH")!.metrics.some(m => m.name.startsWith("Alerts/"))).toBe(false);
        expect(t.last("DBIRTH")!.metrics.some(m => m.props?.connection)).toBe(false);
    });
});

describe("Writes by connection", () => {
    /* A and B are made writable: the config makes them read-only. */
    async function writable (opts: Opts & { confirms?: boolean }) {
        const t = await setup(opts);
        for (const n of ["A", "B"])
            if (t.dev()._metrics.getByName(n))
                t.dev()._metrics.getByName(n).properties.method.value = "GET,SET";
        const failed: string[] = [];
        (console.log as jest.Mock).mockImplementation((m: any) => {
            if (/write of .* failed/.test(String(m))) failed.push(String(m));
        });
        const command = async (metrics: [string, number][]) => {
            t.dev()._handleDCmd({
                metrics: metrics.map(([name, value]) => ({ name, value, type: "Int32" })),
            } as any);
            t.clock.advance(0);
            await settle();
        };
        /* A confirming driver answers each of its writes. */
        const confirm = async (k: string) => {
            for (const w of t.broker.writes(ID[k]))
                t.broker.send("result", w.id, "", ID[k]);
            t.clock.advance(0);
            await settle();
        };
        return { ...t, failed, command, confirm };
    }

    const reported = (t: any) => t.sent.filter((m: Msg) => m.kind == "DDATA")
        .flatMap((m: Msg) => m.metrics.map(x => [x.name, x.value]));

    it.each([["does not confirm", false], ["confirms", true]])(
        "sends each part to its own connection, for a driver that %s", async (_, confirms) => {
            const t = await writable({ confirms });
            await t.up(C1, C2);
            t.clear();
            await t.command([["A", 1], ["B", 2]]);

            /* The same address on each connection, each with its own value. */
            expect(t.broker.writes(ID[C1]).map((w: any) => [w.addr, w.value])).toEqual([["a", 1]]);
            expect(t.broker.writes(ID[C2]).map((w: any) => [w.addr, w.value])).toEqual([["a", 2]]);
            if (confirms) {
                expect(reported(t)).toEqual([]);
                await t.confirm(C1);
                await t.confirm(C2);
            }
            expect(reported(t)).toEqual([["A", 1], ["B", 2]]);
            expect(t.failed).toEqual([]);
        });

    it.each([["does not confirm", false], ["confirms", true]])(
        "fails the part for a connection that is down at once, for a driver that %s", async (_, confirms) => {
            const t = await writable({ confirms });
            await t.up(C1, C2);
            await t.status(C2, "DOWN");
            t.clear();
            await t.command([["A", 1], ["B", 2]]);

            expect(t.broker.of("write", ID[C2])).toHaveLength(0);
            expect(t.broker.of("write", ID[C1])).toHaveLength(1);
            expect(t.failed).toHaveLength(1);
            expect(t.failed[0]).toContain(`write of B failed: connection ${C2} is down`);
            if (confirms) await t.confirm(C1);
            expect(reported(t)).toEqual([["A", 1]]);
        });

    it("fails every write at once while the device is dead", async () => {
        const t = await writable({ conns: [C1] });
        await t.up(C1);
        await t.status(C1, "DOWN");
        t.clear();
        await t.command([["Speed", 3]]);
        expect(t.broker.of("write")).toHaveLength(0);
        expect(t.failed[0]).toContain("the device is offline");
    });
});
