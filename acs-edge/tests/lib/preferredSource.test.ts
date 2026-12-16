/*
 * ACS Edge Agent
 * Preferred sources: the choice of source, the kept readings, time
 * order, the Sparkplug metrics, writes and derived metrics
 * Copyright 2026 University of Sheffield
 *
 * See section 15 of docs/design/2026-12-10-preferred-source-design.md.
 * Section numbers below are from that document.
 */

/* Each driver message is handed over at the end of its turn of the
 * event loop, so a test controls every arrival time. */
process.env.DRIVER_DATA_WAIT_MS = "0";

import { v5 as uuidv5 } from "uuid";

import { load_config } from "../../lib/edge-config";
import { Translator } from "../../lib/translator";
import * as UUIDs from "../../lib/uuids";
import { FakeBroker } from "../support/fakes";
import { ManualClock } from "../support/manual-clock";

/* The controller and a PLC are ordinary connections. The stream is
 * used only for preferred sources, with a timeout of 500 ms. */
const CTL = "c0000000-0000-4000-8000-000000000001";
const STREAM = "c0000000-0000-4000-8000-000000000002";
const PLC = "c0000000-0000-4000-8000-000000000003";
const INSTANCE = "d0000000-0000-4000-8000-000000000001";
const ID: { [k: string]: string } = { [CTL]: "ctl", [STREAM]: "stream", [PLC]: "plc" };

const IN_USE = "Preferred_Source/stream/In_Use";
const FAULT = "Preferred_Source/stream/Fault";
const ACTIVE = "Alerts/Preferred_Source/stream/Active";

const NS = 1_000_000n;

/* Two joint angles read from the controller, each with the stream as
 * its preferred source on one message, and a speed from the PLC. */
const angle = (n: number, extra: any = {}) => ({
    Name: `Angle${n}`, type: "Double", method: "GET,SET", address: `j${n}`,
    path: "$.v", recordToDB: true, engLow: -180, engHigh: 180,
    preferredConnection: STREAM, preferredAddress: "q", preferredPath: `$.q[${n - 1}]`,
    ...extra,
});
const SPEED = { Name: "Speed", type: "Int32", method: "GET", address: "s",
    path: "$.v", recordToDB: true, connection: PLC };

interface Opts {
    tags?:      any[],
    timeout?:   number,
    paused?:    string[],
    required?:  string[],
    /* Leave the PLC out, so the controller is the only active connection. */
    noPlc?:     boolean,
}

function config (opts: Opts = {}) {
    const tags = opts.tags ?? [angle(1), angle(2), ...(opts.noPlc ? [] : [SPEED])];
    return {
        version: 2,
        sparkplug: {},
        connections: [
            { uuid: CTL, name: "Controller", connType: "Driver", driverId: ID[CTL],
                DriverDetails: {}, pollInt: 100, payloadFormat: "JSON", polled: true },
            { uuid: STREAM, name: "Stream", connType: "Driver", driverId: ID[STREAM],
                DriverDetails: {}, payloadFormat: "JSON",
                preferredTimeout: opts.timeout ?? 500 },
            { uuid: PLC, name: "PLC", connType: "Driver", driverId: ID[PLC],
                DriverDetails: {}, pollInt: 1000, payloadFormat: "JSON" },
        ],
        devices: [{
            deviceId: "Robot", templates: [], pubInterval: 0,
            connection: CTL, connections: opts.noPlc ? [STREAM] : [STREAM, PLC],
            requiredConnections: opts.required ?? [],
            ...(opts.paused ? { preferredPaused: opts.paused } : {}),
            tags: [
                { Name: "Instance_UUID", type: "UUID", method: "", value: INSTANCE,
                    recordToDB: false },
                ...tags,
            ],
        }],
    };
}

async function settle () {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

type M = { name: string, value: any, ts?: bigint, props?: any };
type Msg = { kind: string, device: string, metrics: M[] };

async function setup (opts: Opts = {}) {
    const clock = new ManualClock();
    const broker = new FakeBroker({ id: ID[CTL] });
    const sent: Msg[] = [];
    const copy = (ms: any[]) => ms.map(m => ({
        name: m.name, value: m.value, props: m.properties,
        ts: typeof m.timestampNs == "bigint" ? m.timestampNs
            : typeof m.timestamp == "number" ? BigInt(m.timestamp) * NS : undefined,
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
    const loaded = load_config(config(opts));
    tr.runConfig(loaded);

    const t = {
        tr, clock, broker, sent, loaded,
        dev: () => tr.devices["Robot"],
        conn: (k: string) => tr.links.get(k)!.conn as any,
        /* The agent's clock now, in ns. */
        now: () => clock.now_ns(),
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
        /* A driver sends a payload for an address, handled now. */
        async send (k: string, addr: string, payload: any) {
            const topic = t.conn(k).topics.get(addr);
            if (topic === undefined) throw new Error(`No topic for ${addr} on ${k}`);
            broker.send("data", topic, JSON.stringify(payload), ID[k]);
            clock.advance(0);
            await settle();
        },
        /* Time passes. */
        async wait (ms: number) {
            clock.advance(ms);
            await settle();
        },
        kinds: () => sent.map(m => m.kind),
        data: () => sent.filter(m => m.kind == "DDATA"),
        last: (kind: string) => [...sent].reverse().find(m => m.kind == kind),
        find: (m: Msg | undefined, name: string) => m?.metrics.find(x => x.name == name),
        value: (m: Msg | undefined, name: string) => m?.metrics.find(x => x.name == name)?.value,
        /* Every value published for one metric, in order. */
        series: (name: string) => sent.filter(m => m.kind == "DDATA")
            .flatMap(m => m.metrics.filter(x => x.name == name)),
        stored: (name: string) => tr.devices["Robot"]._metrics.getByName(name),
        clear: () => { sent.length = 0; broker.sent.length = 0; },
    };
    await t.up(CTL, STREAM, ...(opts.noPlc ? [] : [PLC]));
    t.clear();
    return t;
}

type T = Awaited<ReturnType<typeof setup>>;

beforeAll(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterAll(() => jest.restoreAllMocks());

/* The stream's message: both angles. */
const q = (a: number, b: number, extra: any = {}) => ({ q: [a, b], ...extra });

/* Start a capture: an ordinary value for Angle1, then the stream. */
async function capture (t: T) {
    await t.send(CTL, "j1", { v: 1 });
    await t.wait(10);
    await t.send(STREAM, "q", q(10, 20));
}

describe("The choice of source (section 7.2)", () => {
    it("takes over at the first preferred reading, with no wait", async () => {
        const t = await setup();
        await t.send(CTL, "j1", { v: 1 });
        expect(t.value(t.last("DDATA"), "Angle1")).toBe(1);
        t.clear();
        await t.wait(10);

        const at = t.now();
        await t.send(STREAM, "q", q(10, 20));
        /* One data message, with both angles and "in use". */
        expect(t.data()).toHaveLength(1);
        const msg = t.data()[0];
        expect(msg.metrics.map(m => [m.name, m.value])).toEqual([
            [IN_USE, true], ["Angle1", 10], ["Angle2", 20],
        ]);
        /* True carries the time of the first preferred reading. */
        expect(t.find(msg, IN_USE)!.ts).toBe(at);
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
    });

    it("keeps an ordinary reading while the preferred source is in use", async () => {
        const t = await setup();
        await capture(t);
        t.clear();
        await t.wait(40);
        await t.send(CTL, "j1", { v: 2 });
        expect(t.sent).toEqual([]);
        expect(t.stored("Angle1").value).toBe(10);
    });

    it("counts an unchanged value as a reading", async () => {
        const t = await setup();
        await capture(t);
        t.clear();
        for (let i = 0; i < 20; i++) {
            await t.wait(100);
            await t.send(STREAM, "q", q(10, 20));
        }
        /* 2 seconds with a timeout of 500 ms, and no return. */
        expect(t.sent).toEqual([]);
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
    });

    it("returns once the timeout passes with no preferred reading", async () => {
        const t = await setup();
        await capture(t);
        t.clear();
        await t.wait(500);
        expect(t.sent).toEqual([]);
        /* The check runs every 50 ms. */
        await t.wait(50);
        expect(t.data()).toHaveLength(1);
        expect(t.value(t.data()[0], IN_USE)).toBe(false);
        expect(t.dev().preferredInUse).toEqual([]);
    });

    it("returns at once when the preferred connection leaves UP", async () => {
        const t = await setup();
        await capture(t);
        await t.wait(40);
        await t.send(CTL, "j1", { v: 2 });
        t.clear();
        await t.status(STREAM, "DOWN");
        /* No death, no null, and no connection alert for the stream. */
        expect(t.kinds()).toEqual(["DDATA"]);
        expect(t.data()[0].metrics.map(m => [m.name, m.value])).toEqual([
            ["Angle1", 2], [IN_USE, false],
        ]);
    });

    it("ignores a preferred reading while its connection is down", async () => {
        const t = await setup();
        await t.status(STREAM, "DOWN");
        t.clear();
        await t.send(STREAM, "q", q(10, 20));
        expect(t.sent).toEqual([]);
    });

    it("changes metrics fed by one message together, and returns one alone when the stream stops carrying it", async () => {
        const t = await setup({ tags: [angle(1), angle(2, { preferredAddress: "q2",
            preferredPath: "$.v" }), SPEED] });
        await t.send(STREAM, "q", q(10, 0));
        await t.send(STREAM, "q2", { v: 20 });
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
        t.clear();
        /* Only q goes on. */
        for (let i = 0; i < 6; i++) {
            await t.wait(100);
            await t.send(STREAM, "q", q(11 + i, 0));
        }
        expect(t.dev().preferredInUse).toEqual(["Angle1"]);
        /* "In use" stays true while any metric uses the stream. */
        expect(t.series(IN_USE)).toEqual([]);
    });

    it("starts every metric on its ordinary source after a reload", async () => {
        const t = await setup();
        await capture(t);
        t.dev().stop();
        t.tr.runConfig(load_config(config()));
        expect(t.dev().preferredInUse).toEqual([]);
    });
});

describe("Readings out of step (section 7.1)", () => {
    it("ignores a preferred reading stamped more than 2 s from the wall clock, with the Clock fault", async () => {
        const t = await setup();
        await t.send(STREAM, "q", q(10, 20, { timestamp: t.clock.now() - 2500 }));
        expect(t.dev().preferredInUse).toEqual([]);
        expect(t.data()[0].metrics.map(m => [m.name, m.value])).toEqual([
            [FAULT, "Clock"], [ACTIVE, true],
        ]);
        t.clear();
        /* An in-step reading takes over and clears the fault. */
        await t.send(STREAM, "q", q(10, 20, { timestamp: t.clock.now() - 1500 }));
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
        expect(t.value(t.data()[0], FAULT)).toBe("None");
        expect(t.value(t.data()[0], ACTIVE)).toBe(false);
    });

    it("does not use the preferred source while the newest ordinary reading is out of step", async () => {
        const t = await setup();
        await t.send(CTL, "j1", { v: 1, timestamp: t.clock.now() + 3000 });
        await t.send(STREAM, "q", q(10, 20));
        /* Angle2 has no ordinary reading out of step, so it changes. */
        expect(t.dev().preferredInUse).toEqual(["Angle2"]);
        expect(t.stored("Angle1").value).toBe(1);
        expect(t.stored(FAULT).value).toBe("Clock");

        await t.send(CTL, "j1", { v: 2 });
        await t.send(STREAM, "q", q(11, 21));
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
    });

    it("returns a metric whose ordinary reading goes out of step while it is in use", async () => {
        const t = await setup();
        await capture(t);
        t.clear();
        await t.send(CTL, "j1", { v: 5, timestamp: t.clock.now() + 3000 });
        expect(t.dev().preferredInUse).toEqual(["Angle2"]);
        expect(t.stored("Angle1").value).toBe(5);
    });
});

describe("The return to the ordinary source (section 7.3)", () => {
    /* The table of section 7.3, with times in ms after the start. */
    it("publishes the kept readings in one data message, each at its own time", async () => {
        const t = await setup();
        const t0 = t.now();
        const at = (ms: number) => t0 + BigInt(ms) * NS;
        await t.send(STREAM, "q", q(0, 0));
        /* Stream readings every 1 ms to 2000 ms, controller readings
         * every 100 ms, each kept until the next stream reading. */
        for (let ms = 1; ms <= 2000; ms++) {
            await t.wait(1);
            if (ms % 100 == 50) await t.send(CTL, "j1", { v: -ms });
            await t.send(STREAM, "q", q(ms / 100, 0));
        }
        expect(t.series("Angle1").map(m => m.value)).not.toContain(-50);
        t.clear();

        /* The last stream reading was at 2000. Five controller readings
         * arrive in the wait. */
        for (const ms of [2040, 2140, 2240, 2340, 2440]) {
            await t.wait(ms - Number((t.now() - t0) / NS));
            await t.send(CTL, "j1", { v: ms });
        }
        expect(t.sent).toEqual([]);

        /* The check, every 50 ms, finds more than 500 ms of silence at
         * 2550. */
        await t.wait(109);
        expect(t.sent).toEqual([]);
        await t.wait(1);
        expect(t.data()).toHaveLength(1);
        const msg = t.data()[0];
        expect(msg.metrics.map(m => [m.name, m.value, m.ts])).toEqual([
            ["Angle1", 2040, at(2040)],
            ["Angle1", 2140, at(2140)],
            ["Angle1", 2240, at(2240)],
            ["Angle1", 2340, at(2340)],
            ["Angle1", 2440, at(2440)],
            [IN_USE, false, at(2000) + 1n],
        ]);

        /* A controller reading after the return is published at once. */
        t.clear();
        await t.wait(10);
        await t.send(CTL, "j1", { v: 1 });
        expect(t.value(t.last("DDATA"), "Angle1")).toBe(1);
    });

    it("passes kept readings through the change test", async () => {
        const t = await setup();
        await capture(t);
        for (const v of [10, 10, 7]) {
            await t.wait(40);
            await t.send(CTL, "j1", { v });
        }
        t.clear();
        await t.wait(600);
        expect(t.series("Angle1").map(m => m.value)).toEqual([7]);
    });

    it("discards kept readings when a later preferred reading arrives", async () => {
        const t = await setup();
        await capture(t);
        await t.wait(40);
        await t.send(CTL, "j1", { v: 99 });
        await t.wait(10);
        await t.send(STREAM, "q", q(11, 21));
        t.clear();
        await t.wait(600);
        expect(t.series("Angle1")).toEqual([]);
        expect(t.series(IN_USE).map(m => m.value)).toEqual([false]);
    });

    it("publishes nothing for a metric with no ordinary reading in the wait, which keeps its value", async () => {
        const t = await setup();
        await capture(t);
        t.clear();
        await t.wait(600);
        expect(t.data()[0].metrics.map(m => m.name)).toEqual([IN_USE]);
        expect(t.stored("Angle1").value).toBe(10);
    });

    it("publishes nothing while the device is dead", async () => {
        const t = await setup({ noPlc: true });
        await t.status(CTL, "DOWN");
        expect(t.kinds()).toEqual(["DDEATH"]);
        t.clear();
        await t.send(STREAM, "q", q(10, 20));
        await t.wait(600);
        expect(t.sent).toEqual([]);
        expect(t.dev().preferredInUse).toEqual([]);
    });

    it("forgets a capture when the device dies, and is born on its ordinary source", async () => {
        const t = await setup({ noPlc: true });
        await capture(t);
        await t.status(CTL, "DOWN");
        expect(t.dev().preferredInUse).toEqual([]);
        t.clear();
        await t.status(CTL, "UP");
        expect(t.value(t.last("DBIRTH"), IN_USE)).toBe(false);
    });
});

describe("Nulls (section 8.4)", () => {
    it("publishes no null when the preferred connection goes down", async () => {
        const t = await setup();
        await capture(t);
        await t.status(STREAM, "DOWN");
        expect(t.stored("Angle1").value).toBe(10);
        expect(t.series("Angle1").every(m => m.value !== null)).toBe(true);
    });

    it("nulls a metric on its ordinary source when its ordinary connection goes down", async () => {
        const t = await setup();
        await t.send(CTL, "j1", { v: 1 });
        t.clear();
        await t.status(CTL, "DOWN");
        expect(t.value(t.last("DDATA"), "Angle1")).toBe(null);
    });

    it("keeps a metric on its preferred source until the return, then the kept readings and one null", async () => {
        const t = await setup();
        await capture(t);
        await t.wait(40);
        await t.send(CTL, "j1", { v: 3 });
        t.clear();
        await t.status(CTL, "DOWN");
        /* The controller's alert, and no null for either angle. */
        expect(t.data()[0].metrics.map(m => [m.name, m.value])).toEqual([
            ["Alerts/Connection/ctl/Active", true],
        ]);
        /* Stream readings go on. */
        await t.wait(10);
        await t.send(STREAM, "q", q(12, 22));
        expect(t.value(t.last("DDATA"), "Angle1")).toBe(12);
        t.clear();
        await t.wait(600);
        const msg = t.data()[0];
        expect(msg.metrics.map(m => [m.name, m.value])).toEqual([
            ["Angle1", null], [IN_USE, false], ["Angle2", null],
        ]);
        /* The null is after the last stream value. */
        expect(t.find(msg, "Angle1")!.ts! > t.stored(IN_USE).timestampNs - 1n).toBe(true);
    });
});

describe("Time order (section 7.4)", () => {
    it("skips preferred readings from a stream clock that runs behind, but counts them", async () => {
        const t = await setup();
        await t.send(CTL, "j1", { v: 1 });
        const last = t.stored("Angle1").timestampNs;
        t.clear();
        /* The stream's clock is 300 ms behind. */
        await t.wait(100);
        await t.send(STREAM, "q", q(10, 20, { timestamp: t.clock.now() - 300 }));
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
        expect(t.stored("Angle1").value).toBe(1);
        expect(t.stored("Angle1").timestampNs).toBe(last);
        /* Angle2 had no value, so its first stream sample is later. */
        expect(t.stored("Angle2").value).toBe(20);

        /* Once the stream's times pass the last published one they are
         * used. */
        await t.wait(300);
        await t.send(STREAM, "q", q(11, 21, { timestamp: t.clock.now() - 300 }));
        expect(t.stored("Angle1").value).toBe(11);
    });

    it("never drops an ordinary reading after a stream clock that runs ahead, but moves its time", async () => {
        const t = await setup();
        /* The stream's clock is 1500 ms ahead, inside the step limit. */
        await t.send(STREAM, "q", q(10, 20, { timestamp: t.clock.now() + 1500 }));
        const ahead = t.stored("Angle1").timestampNs;
        t.clear();
        await t.wait(40);
        await t.send(CTL, "j1", { v: 1 });
        await t.wait(40);
        await t.send(CTL, "j1", { v: 2 });
        await t.wait(520);
        expect(t.series("Angle1").map(m => [m.value, m.ts])).toEqual([
            [1, ahead + 1n], [2, ahead + 2n],
        ]);
        /* And after the return, until the clock passes the stream's. */
        await t.wait(10);
        await t.send(CTL, "j1", { v: 3 });
        expect(t.stored("Angle1").value).toBe(3);
        expect(t.stored("Angle1").timestampNs).toBe(ahead + 3n);
        await t.wait(1000);
        await t.send(CTL, "j1", { v: 4 });
        expect(t.stored("Angle1").timestampNs).toBe(t.now());
    });
});

describe("The Sparkplug metrics (section 8)", () => {
    it("puts the preferred source in the birth, with the device's preferred metrics", async () => {
        const t = await setup();
        await t.dev()._publishDBirth();
        const birth = t.last("DBIRTH")!;
        const props = t.find(birth, "Angle1")!.props;
        expect(props.preferredConnection.value).toBe(STREAM);
        expect(props.preferredAddress.value).toBe("q");
        expect(props.preferredPath.value).toBe("$.q[0]");
        expect(t.find(birth, "Speed")!.props.preferredConnection).toBeUndefined();

        const instance = uuidv5([UUIDs.Special.V5Metric, INSTANCE, STREAM, "Preferred_Source"].join(":"),
            UUIDs.Special.FactoryPlus);
        expect(Object.fromEntries(birth.metrics
            .filter(m => m.name.includes("Preferred_Source/"))
            .map(m => [m.name, m.value]))).toEqual({
            [IN_USE]: false,
            [FAULT]: "None",
            "Alerts/Preferred_Source/stream/Schema_UUID": UUIDs.Schema.Alert,
            "Alerts/Preferred_Source/stream/Instance_UUID": instance,
            "Alerts/Preferred_Source/stream/Type": UUIDs.Alert.PreferredSource,
            [ACTIVE]: false,
        });
        /* Not the connection alert's instance. */
        expect(birth.metrics.some(m => m.name.startsWith("Alerts/Connection/stream"))).toBe(false);
    });

    it("gives a preferred-only connection no part in the alive rule", async () => {
        const t = await setup({ noPlc: true });
        await t.status(STREAM, "DOWN");
        await t.status(STREAM, "UP");
        expect(t.kinds()).toEqual([]);
        /* A device with one ordinary connection has no connection alerts. */
        await t.dev()._publishDBirth();
        expect(t.last("DBIRTH")!.metrics.some(m => m.name.startsWith("Alerts/Connection/"))).toBe(false);
    });

    it("can't require a preferred-only connection", async () => {
        const t = await setup({ noPlc: true, required: [STREAM] });
        expect(t.loaded.devices[0].required).toEqual([]);
        expect(t.loaded.problems.join()).toMatch(/only for preferred sources/);
        await t.status(STREAM, "DOWN");
        expect(t.kinds()).toEqual([]);
    });

    it.each(["CONF", "AUTH", "ADDR"])("has the Driver fault when a preferred-only connection reports %s", async (status) => {
        const t = await setup();
        await t.status(STREAM, status);
        expect(t.stored(FAULT).value).toBe("Driver");
        expect(t.stored(ACTIVE).value).toBe(true);
        await t.status(STREAM, "UP");
        expect(t.stored(FAULT).value).toBe("None");
        expect(t.stored(ACTIVE).value).toBe(false);
    });

    it("has no Driver fault for a connection that also carries an ordinary source", async () => {
        const t = await setup({ tags: [angle(1), { ...SPEED, connection: STREAM }] });
        await t.status(STREAM, "ADDR");
        expect(t.stored(FAULT).value).toBe("None");
    });

    it("has the Timeout fault after more than 10 returns in a minute, and clears it", async () => {
        const t = await setup();
        for (let i = 0; i < 11; i++) {
            await t.send(STREAM, "q", q(i, i));
            await t.wait(600);
        }
        expect(t.stored(FAULT).value).toBe("Timeout");
        expect(t.stored(ACTIVE).value).toBe(true);
        t.clear();
        await t.wait(60_000);
        expect(t.stored(FAULT).value).toBe("None");
        expect(t.value(t.last("DDATA"), ACTIVE)).toBe(false);
    });

    it("has the Disagreement fault after five disagreeing readings, and clears it after five agreeing", async () => {
        const t = await setup();
        await t.send(STREAM, "q", q(100, 0));
        /* The range is 360, so the stream's 100 is widened by 18. */
        const step = async (ord: number) => {
            await t.wait(10);
            await t.send(STREAM, "q", q(100, 0));
            await t.wait(10);
            await t.send(CTL, "j1", { v: ord });
        };
        for (let i = 0; i < 4; i++) await step(0);
        expect(t.stored(FAULT).value).toBe("None");
        await step(0);
        expect(t.stored(FAULT).value).toBe("Disagreement");
        /* The choice of source is unchanged. */
        expect(t.dev().preferredInUse).toEqual(["Angle1", "Angle2"]);
        for (let i = 0; i < 4; i++) await step(117);
        expect(t.stored(FAULT).value).toBe("Disagreement");
        await step(118);
        expect(t.stored(FAULT).value).toBe("None");
    });

    it("compares a Boolean with the states the stream showed", async () => {
        const door = { Name: "Door", type: "Boolean", method: "GET", address: "d",
            path: "$.v", recordToDB: true, preferredConnection: STREAM,
            preferredAddress: "q", preferredPath: "$.door" };
        const t = await setup({ tags: [door] });
        for (let i = 0; i < 5; i++) {
            await t.wait(10);
            await t.send(STREAM, "q", { door: true });
            await t.wait(10);
            await t.send(CTL, "d", { v: false });
        }
        expect(t.stored(FAULT).value).toBe("Disagreement");
    });

    it("leaves a metric with no range out of the disagreement check", async () => {
        const t = await setup({ tags: [angle(1, { engLow: undefined, engHigh: undefined })] });
        for (let i = 0; i < 6; i++) {
            await t.wait(10);
            await t.send(STREAM, "q", q(100, 0));
            await t.wait(10);
            await t.send(CTL, "j1", { v: 0 });
        }
        expect(t.stored(FAULT).value).toBe("None");
    });
});

describe("Pausing a preferred connection (section 5.3)", () => {
    it("reads only the ordinary source, and keeps the mapping in the birth", async () => {
        const t = await setup({ paused: [STREAM] });
        expect(t.loaded.devices[0].preferred).toBeUndefined();
        await t.send(CTL, "j1", { v: 1 });
        expect(t.stored("Angle1").value).toBe(1);
        expect(t.conn(STREAM).topics.size).toBe(0);
        await t.dev()._publishDBirth();
        const birth = t.last("DBIRTH")!;
        expect(t.find(birth, "Angle1")!.props.preferredConnection.value).toBe(STREAM);
        expect(t.find(birth, IN_USE)).toBeUndefined();
    });
});

describe("Writes (section 9)", () => {
    async function writable (opts: Opts = {}) {
        const t = await setup(opts);
        const failed: string[] = [];
        (console.log as jest.Mock).mockImplementation((m: any) => {
            if (/write of .* failed/.test(String(m))) failed.push(String(m));
        });
        const command = async (name: string, value: number) => {
            t.dev()._handleDCmd({ metrics: [{ name, value, type: "Double" }] } as any);
            t.clock.advance(0);
            await settle();
        };
        return { ...t, failed, command };
    }

    it("sends a command to the ordinary address while the preferred source is in use, and keeps the value", async () => {
        const t = await writable();
        await capture(t);
        t.clear();
        await t.command("Angle1", 45);
        expect(t.broker.writes(ID[CTL]).map((w: any) => [w.addr, w.value])).toEqual([["j1", 45]]);
        expect(t.broker.of("write", ID[STREAM])).toHaveLength(0);
        /* The written value is kept, not published. */
        expect(t.series("Angle1")).toEqual([]);
        await t.wait(600);
        expect(t.series("Angle1").map(m => m.value)).toEqual([45]);
    });

    it("publishes a written value at once on the ordinary source", async () => {
        const t = await writable();
        await t.command("Angle1", 45);
        expect(t.series("Angle1").map(m => m.value)).toEqual([45]);
    });

    it("fails a write at once when the ordinary connection is down, while the stream supplies values", async () => {
        const t = await writable();
        await capture(t);
        await t.status(CTL, "DOWN");
        await t.wait(10);
        await t.send(STREAM, "q", q(11, 21));
        t.clear();
        await t.command("Angle1", 45);
        expect(t.broker.of("write")).toHaveLength(0);
        expect(t.failed[0]).toContain(`write of Angle1 failed: connection ${CTL} is down`);
    });
});

describe("Derived metrics with a preferred input (section 10)", () => {
    const RAD = { Name: "Angle1_Rad", type: "Double", method: "GET", recordToDB: true,
        derived: { Kind: "Scale", Inputs: { x: { Metric: "Angle1" } }, Scale: 0.5 } };

    it("gives the rule the readings of the source in use, and the kept readings at the return", async () => {
        const t = await setup({ tags: [angle(1), RAD] });
        await t.send(CTL, "j1", { v: 2 });
        expect(t.stored("Angle1_Rad").value).toBe(1);
        await t.wait(10);
        await t.send(STREAM, "q", q(10, 0));
        expect(t.value(t.last("DDATA"), "Angle1_Rad")).toBe(5);
        await t.wait(40);
        await t.send(CTL, "j1", { v: 4 });
        /* Kept: the rule gets nothing in the wait. */
        expect(t.stored("Angle1_Rad").value).toBe(5);
        t.clear();
        await t.wait(600);
        const msg = t.data()[0];
        expect(msg.metrics.map(m => [m.name, m.value])).toEqual([
            ["Angle1", 4], [IN_USE, false], ["Angle1_Rad", 2],
        ]);
    });

    it("changes derivedRev when a preferred source is added or changed, and not when it is paused", async () => {
        const rev = async (opts: Opts) => {
            const t = await setup(opts);
            await t.dev()._publishDBirth();
            return t.find(t.last("DBIRTH"), "Angle1_Rad")!.props.derivedRev.value;
        };
        const plain = await rev({ tags: [angle(1, { preferredConnection: undefined,
            preferredAddress: undefined, preferredPath: undefined }), RAD] });
        const pref = await rev({ tags: [angle(1), RAD] });
        const other = await rev({ tags: [angle(1, { preferredPath: "$.q[5]" }), RAD] });
        const paused = await rev({ tags: [angle(1), RAD], paused: [STREAM] });
        expect(new Set([plain, pref, other]).size).toBe(3);
        expect(paused).toBe(pref);
    });
});

describe("A device with no preferred source", () => {
    it("has no preferred metrics or properties, and subscribes as before", async () => {
        const t = await setup({ tags: [angle(1, { preferredConnection: undefined,
            preferredAddress: undefined, preferredPath: undefined }), SPEED] });
        expect(t.loaded.devices[0].preferred).toBeUndefined();
        await t.dev()._publishDBirth();
        const birth = t.last("DBIRTH")!;
        expect(birth.metrics.some(m => m.name.includes("Preferred_Source"))).toBe(false);
        expect(birth.metrics.some(m => m.props?.preferredConnection)).toBe(false);
        expect(t.conn(STREAM).topics.size).toBe(0);
    });

    it("ignores a preferred source on a connection the device does not have", async () => {
        const t = await setup({ tags: [angle(1, { preferredConnection: "nope" })] });
        expect(t.loaded.devices[0].preferred).toBeUndefined();
        expect(t.loaded.problems.join()).toMatch(/preferred source on a connection the device does not have/);
        await t.send(CTL, "j1", { v: 1 });
        expect(t.stored("Angle1").value).toBe(1);
    });
});
