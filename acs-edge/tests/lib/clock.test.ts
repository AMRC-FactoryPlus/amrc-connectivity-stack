/*
 * ACS Edge Agent
 * The agent's devices, connections and node take their time and their
 * timers from the clock they are given
 * Copyright 2026 University of Sheffield
 *
 * A test passes a ManualClock and moves time itself, so it checks
 * timing rules without waiting. The last test fails if the code these
 * objects run reads the system time or sets a timer of its own.
 */

import fs from "fs";
import path from "path";
import { EventEmitter } from "events";
import Long from "long";

import { system_clock } from "../../lib/clock";
import { Device, DeviceConnection } from "../../lib/device";
import { DriverConnection } from "../../lib/devices/driver";
import { DriverBroker } from "../../lib/driverBroker";
import { SparkplugNode } from "../../lib/sparkplugNode";
import { reHashConf } from "../../utils/FormatConfig";
import { ManualClock } from "../support/manual-clock";

const START = Date.UTC(2026, 5, 1, 12, 0, 0);
const ns = (ms: number) => BigInt(ms) * 1_000_000n;
const as_ns = (v: any) => BigInt(Long.isLong(v) ? v.toString() : v);

/* Let the node's async publishing run, which takes a few turns of the
 * event loop. The tests use real timers, so this is the real loop. */
const settle = async () => {
    for (let i = 0; i < 5; i++)
        await new Promise(r => setImmediate(r));
};

describe("the system clock", () => {
    test("reads the wall clock in milliseconds and nanoseconds", () => {
        const before = Date.now();
        const ms = system_clock.now();
        const nsec = system_clock.now_ns();
        const after = Date.now();
        expect(ms).toBeGreaterThanOrEqual(before);
        expect(ms).toBeLessThanOrEqual(after);
        /* hrtime is aligned to Date.now() once, to about 1 ms. */
        expect(Number(nsec / 1_000_000n)).toBeGreaterThanOrEqual(before - 2);
        expect(Number(nsec / 1_000_000n)).toBeLessThanOrEqual(after + 2);
    });

    test("never goes back in nanoseconds", () => {
        let last = system_clock.now_ns();
        for (let i = 0; i < 1000; i++) {
            const next = system_clock.now_ns();
            expect(next >= last).toBe(true);
            last = next;
        }
    });

    test("runs timers, intervals and immediates, and cancels each", async () => {
        const ran: string[] = [];
        system_clock.clear_timeout(system_clock.set_timeout(() => ran.push("cancelled"), 1));
        system_clock.clear_immediate(system_clock.set_immediate(() => ran.push("cancelled")));
        system_clock.set_immediate(() => ran.push("immediate"));
        system_clock.set_timeout(() => ran.push("timeout"), 1);
        let n = 0;
        const every = system_clock.set_interval(() => {
            if (++n == 2) system_clock.clear_interval(every);
        }, 1);
        await new Promise(r => setTimeout(r, 30));
        expect(ran).toEqual(["immediate", "timeout"]);
        expect(n).toBe(2);
    });
});

describe("ManualClock", () => {
    test("stands still until advanced", () => {
        const clock = new ManualClock(START);
        expect(clock.now()).toBe(START);
        expect(clock.now_ns()).toBe(ns(START));
        clock.advance(250);
        expect(clock.now()).toBe(START + 250);
        expect(clock.now_ns()).toBe(ns(START + 250));
    });

    test("runs timers in time order, each at its own due time", () => {
        const clock = new ManualClock(START);
        const ran: [string, number][] = [];
        clock.set_timeout(() => ran.push(["b", clock.now()]), 20);
        clock.set_timeout(() => ran.push(["a", clock.now()]), 10);
        clock.set_timeout(() => ran.push(["c", clock.now()]), 20);
        clock.advance(19);
        expect(ran).toEqual([["a", START + 10]]);
        clock.advance(1);
        expect(ran).toEqual([["a", START + 10], ["b", START + 20], ["c", START + 20]]);
        expect(clock.pending).toBe(0);
    });

    test("repeats an interval until it is cleared", () => {
        const clock = new ManualClock(START);
        const at: number[] = [];
        const h = clock.set_interval(() => at.push(clock.now() - START), 100);
        clock.advance(350);
        expect(at).toEqual([100, 200, 300]);
        clock.clear_interval(h);
        clock.advance(1000);
        expect(at).toEqual([100, 200, 300]);
    });

    test("never runs a cleared timer, and runs immediates before timers", () => {
        const clock = new ManualClock(START);
        const ran: string[] = [];
        clock.clear_timeout(clock.set_timeout(() => ran.push("cleared"), 5));
        clock.set_timeout(() => ran.push("timer"), 0);
        clock.set_immediate(() => ran.push("immediate"));
        clock.clear_immediate(clock.set_immediate(() => ran.push("cleared")));
        clock.advance(10);
        expect(ran).toEqual(["immediate", "timer"]);
    });

    test("takes a delay below 1 ms or of no number as 1 ms, as Node does", () => {
        const clock = new ManualClock(START);
        const ran: number[] = [];
        clock.set_timeout(() => ran.push(clock.now() - START), 0);
        clock.set_timeout(() => ran.push(clock.now() - START), undefined as any);
        clock.set_timeout(() => ran.push(clock.now() - START), 2.7);
        clock.advance(5);
        expect(ran).toEqual([1, 1, 2]);
    });
});

/* A Sparkplug client that records what the node publishes. */
class FakeClient extends EventEmitter {
    calls: [string, ...any[]][] = [];
    connect () {}
    stop () {}
    publishNodeBirth (p: any) { this.calls.push(["NBIRTH", p]); }
    publishNodeData (p: any) { this.calls.push(["NDATA", p]); }
    publishDeviceBirth (d: string, p: any) { this.calls.push(["DBIRTH", d, p]); }
    publishDeviceData (d: string, p: any) { this.calls.push(["DDATA", d, p]); }
    publishDeviceDeath (d: string, p: any) { this.calls.push(["DDEATH", d, p]); }
    of (kind: string) { return this.calls.filter(c => c[0] == kind).map(c => c[c.length - 1]); }
}

async function node_on (clock: ManualClock) {
    const client = new FakeClient();
    const fplus: any = { MQTT: { basic_sparkplug_node: async () => client } };
    const node = await new SparkplugNode(fplus, {
        address: { group: "G", node: "N" } as any,
        uuid: "11111111-2222-4333-8444-555555555555",
    } as any, clock).init();
    client.emit("connect");
    client.emit("birth");
    await settle();
    return { node, client };
}

/* A connection the device reads nothing through. */
class Quiet extends DeviceConnection {}

function device_on (clock: ManualClock, node: SparkplugNode, pubInterval = 0) {
    const conf = reHashConf({ deviceConnections: [{
        name: "c", connType: "MQTT", payloadFormat: "JSON",
        devices: [{ deviceId: "D", pubInterval, payloadFormat: "JSON", templates: [],
            tags: [{ Name: "Temp", type: "Double", method: "GET",
                address: "a", path: "$.v", value: null, recordToDB: true }] }],
    }] });
    const conn = new Quiet("Quiet", clock);
    const dev = new Device(node, conn, {
        deviceId: "D", pollInt: 0, pubInterval, templates: [],
        metrics: conf.deviceConnections[0].devices[0].metrics,
        payloadFormat: "JSON",
    } as any, clock);
    return { dev, conn };
}

const by_name = (payload: any) =>
    Object.fromEntries(payload.metrics.map((m: any) => [m.name, m]));

describe("the agent on a manual clock", () => {
    let stops: (() => void)[] = [];
    afterEach(() => { stops.forEach(s => s()); stops = []; });

    test("stamps a value with no time in its payload with the clock's time", async () => {
        const clock = new ManualClock(START);
        const { node, client } = await node_on(clock);
        const { dev } = device_on(clock, node);
        stops.push(() => dev.stop());

        dev._deviceConnected();
        await settle();
        const [birth] = client.of("DBIRTH");
        expect(as_ns(birth.timestamp)).toBe(ns(START));
        expect(as_ns(by_name(birth)["Device Control/Polling Interval"].timestamp)).toBe(ns(START));

        clock.advance(1234.567891);
        dev._handleData({ a: Buffer.from(JSON.stringify({ v: 1.5 })) }, true);
        await settle();

        const [data] = client.of("DDATA");
        expect(as_ns(data.timestamp)).toBe(ns(START + 1234));
        /* A DDATA after the birth names its metrics by alias. */
        expect(data.metrics).toHaveLength(1);
        const [temp] = data.metrics;
        expect(temp.value).toBe(1.5);
        expect(as_ns(temp.timestamp)).toBe(ns(START) + 1_234_567_891n);
    });

    test("stamps a device death with the clock's time", async () => {
        const clock = new ManualClock(START);
        const { node, client } = await node_on(clock);
        clock.advance(60_000);
        await node.publishDDeath("D");
        const [death] = client.of("DDEATH");
        expect(as_ns(death.timestamp)).toBe(ns(START + 60_000));
    });

    test("holds values for the publish interval, which runs on the clock", async () => {
        const clock = new ManualClock(START);
        const { node, client } = await node_on(clock);
        const { dev } = device_on(clock, node, 1000);
        stops.push(() => dev.stop());

        dev._deviceConnected();
        await settle();
        /* The device subscribes on its 100 ms ready check, which starts
         * the publish interval. */
        clock.advance(100);
        await settle();

        dev._handleData({ a: Buffer.from(JSON.stringify({ v: 1 })) }, true);
        clock.advance(10);
        dev._handleData({ a: Buffer.from(JSON.stringify({ v: 2 })) }, true);
        clock.advance(989);
        await settle();
        expect(client.of("DDATA")).toEqual([]);

        clock.advance(1);
        await settle();
        const [data] = client.of("DDATA");
        expect(data.metrics.map((m: any) => [m.value, as_ns(m.timestamp) - ns(START)]))
            .toEqual([[1, ns(100)], [2, ns(110)]]);
    });
});

describe("a driver connection on a manual clock", () => {
    class FakeBroker {
        listener?: (m: any) => void;
        on (_ev: string, l: (m: any) => void) { this.listener = l; }
        off () { this.listener = undefined; }
        publish () {}
        send (msg: string, data: string, payload: string) {
            this.listener?.({ id: "drv", msg, data, payload: Buffer.from(payload) });
        }
    }

    test("gathers data for the data wait on the clock and records its arrival from the clock", () => {
        const clock = new ManualClock(START);
        const broker = new FakeBroker();
        const conn = new DriverConnection("Driver", {}, "drv",
            broker as unknown as DriverBroker, clock);
        conn.open();
        conn.addrs.set("1", "a");
        conn.addrs.set("2", "b");
        const got: any[] = [];
        conn.on("data", (obj, _p, group) => got.push({
            addrs: Object.keys(obj), received: group.received }));

        clock.advance(3);
        broker.send("data", "1", "x");
        clock.advance(4);
        broker.send("data", "2", "y");
        clock.advance(5);
        expect(got).toEqual([]);

        /* The default wait is 10 ms from the first value. */
        clock.advance(1);
        expect(got).toEqual([{
            addrs: ["a", "b"],
            received: {
                a: { ms: START + 3, ns: ns(START + 3) },
                b: { ms: START + 7, ns: ns(START + 7) },
            },
        }]);
        conn.close();
        expect(clock.pending).toBe(0);
    });
});

describe("the code that runs on a clock", () => {
    const FILES = [
        "lib/device.ts",
        "lib/devices/driver.ts",
        "lib/sparkplugNode.ts",
        "lib/helpers/typeHandler.ts",
    ];
    /* Reading the system time, or setting a timer, other than through
     * the clock. new Date(x) parses a value and is allowed. */
    const SYSTEM_TIME = /\b(Date\.now|process\.hrtime|performance\.now|setTimeout|setInterval|setImmediate|clearTimeout|clearInterval|clearImmediate)\b|\bnew Date\(\s*\)/;

    const code_lines = (src: string) => src
        .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ""))
        .split("\n")
        .map((line, i) => [i + 1, line.replace(/\/\/.*$/, "")] as const);

    test.each(FILES)("%s reads time and sets timers only through its clock", file => {
        const src = fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
        const found = code_lines(src)
            .filter(([, line]) => SYSTEM_TIME.test(line))
            .map(([n, line]) => `${file}:${n}: ${line.trim()}`);
        expect(found).toEqual([]);
    });
});
