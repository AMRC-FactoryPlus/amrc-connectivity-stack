/*
 * ACS Edge Agent
 * Edge Agent demo: tests on the live mocks and their control routes
 * Copyright 2026 University of Sheffield
 */

import http from "http";

import mqtt from "mqtt";
import { AttributeIds, OPCUAClient } from "node-opcua";

import * as model from "../demo/model";
import { demo_manifests } from "../demo/manifests";
import { control_server } from "../run-mocks";
import {
    DEMO_MOCKS, DemoPlant, LiveHttp, LiveOpcua, PlcMock, StreamMock, TOPICS, demo_routes,
} from "./live";

/* A cycle start, some way after the meter's zero. */
const T0 = model.ORIGIN + 10 * 24 * 3600_000;

/* Ports clear of the other rig tests. */
const PORTS: { [id: string]: number } = {
    "opcua-1": 24840, "opcua-2": 24841,
    "mqtt-1": 21883, "mqtt-2": 21884, "mqtt-3": 21885, "mqtt-4": 21886, "mqtt-5": 21887,
    "rest-1": 28080, "rest-2": 28081,
};
const CONTROL = 29000;

/* Poll until `ok` holds; the bound only marks a failure. */
async function until (ok: () => boolean, what: string, bound = 10_000) {
    const end = Date.now() + bound;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
        await new Promise(r => setImmediate(r));
    }
}

function request (method: string, port: number, path: string, body?: any) {
    return new Promise<{ status: number, json: any }>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path, method }, res => {
            let text = "";
            res.on("data", d => text += d);
            res.on("end", () => {
                let json;
                try { json = JSON.parse(text); } catch { json = text; }
                resolve({ status: res.statusCode!, json });
            });
        });
        req.on("error", reject);
        req.end(body == undefined ? undefined : JSON.stringify(body));
    });
}

/* A client subscribed to one mock's broker, keeping what it gets. */
async function listen (port: number) {
    const client = mqtt.connect(`mqtt://127.0.0.1:${port}`);
    const got: { topic: string, json: any }[] = [];
    client.on("message", (topic, payload) =>
        got.push({ topic, json: JSON.parse(payload.toString()) }));
    await client.subscribeAsync("#");
    return { client, got };
}

describe("live MQTT mocks", () => {
    let now = T0;
    const plant = new DemoPlant({ now: () => now, ticking: false, ports: PORTS });
    const ids = ["mqtt-1", "mqtt-2", "mqtt-3", "mqtt-4"];

    beforeAll(async () => {
        jest.spyOn(console, "log").mockImplementation(() => {});
        await plant.start(ids);
    });
    afterAll(async () => {
        await plant.stop();
        jest.restoreAllMocks();
    });

    test("the meter publishes the model's sample, stamped with the boundary", async () => {
        const { client, got } = await listen(PORTS["mqtt-4"]);
        try {
            const t = T0 + 35_000;
            await plant.mock("mqtt-4")!.on_tick(t);
            await until(() => got.length == 1, "the meter reading");
            expect(got[0].topic).toBe(TOPICS.meter);
            expect(got[0].json).toEqual(model.meter_sample(t));
        }
        finally { await client.endAsync(); }
    });

    test("M1's sensors follow the model", async () => {
        const { client, got } = await listen(PORTS["mqtt-3"]);
        try {
            const t = T0 + 40_500;
            await plant.mock("mqtt-3")!.on_tick(t);
            await until(() => got.length == 1, "the sensor reading");
            expect(got[0].topic).toBe(TOPICS.sensors);
            expect(got[0].json).toEqual(model.m1_sensors(t));
            expect(got[0].json.rpm).toBeGreaterThan(7990);
        }
        finally { await client.endAsync(); }
    });

    test("the PLC publishes on change and every 5 s", async () => {
        const plc = plant.mock("mqtt-2") as PlcMock;
        await plc.resync();
        const { client, got } = await listen(PORTS["mqtt-2"]);
        try {
            const t = T0 + 10_000;
            await plc.on_tick(t);
            await plc.on_tick(t + 100);
            await plc.on_tick(t + 4900);
            await until(() => got.length == 1, "the first PLC state");
            expect(got[0].json).toEqual({ ...model.plc(t), timestamp: t });

            await plc.on_tick(t + 5000);
            await until(() => got.length == 2, "the heartbeat");
            expect(got[1].json.timestamp).toBe(t + 5000);

            now = t + 5050;
            plant.event("estop", 10);
            await plc.on_tick(t + 5100);
            await until(() => got.length == 3, "the e-stop");
            expect(got[2].json).toMatchObject({ estop_ok: false, stack: 4 });
            plant.events.length = 0;
        }
        finally { await client.endAsync(); }
    });

    test("the stream publishes only during a capture, with its offset and skew", async () => {
        const stream = plant.mock("mqtt-1") as StreamMock;
        const { client, got } = await listen(PORTS["mqtt-1"]);
        try {
            now = T0 + 92_000;
            const before = stream.status().delivered;
            await stream.on_tick(now);
            expect(stream.status().delivered).toBe(before);

            stream.tweak({ capture: { seconds: 2 }, offset: 0.6, skew_ms: 10_000 });
            const t = now + 1050;
            await stream.on_tick(t);
            await until(() => got.length == 1, "a stream sample");
            const want = model.stream_sample(t);
            expect(got[0].topic).toBe(TOPICS.stream);
            expect(got[0].json.timestamp).toBe(t + 10_000);
            got[0].json.q.forEach((q: number, n: number) =>
                expect(q).toBeCloseTo(want.q[n] + 0.6, 12));

            await stream.on_tick(now + 2000);
            expect(stream.status().delivered).toBe(before + 1);

            /* A clean capture clears the offset and the skew. */
            stream.tweak({ capture: { seconds: 1 } });
            expect(stream.offset).toBe(0);
            expect(stream.skew_ms).toBe(0);
            stream.tweak({ reset: true });
            expect(stream.publishing(now + 100)).toBe(false);
        }
        finally { await client.endAsync(); }
    });

    test("a flicker is on for on_ms in every on_ms + off_ms", () => {
        const stream = plant.mock("mqtt-1") as StreamMock;
        now = T0;
        stream.tweak({ flicker: { on_ms: 1000, off_ms: 3000, seconds: 70 } });
        expect(stream.publishing(T0)).toBe(true);
        expect(stream.publishing(T0 + 950)).toBe(true);
        expect(stream.publishing(T0 + 1000)).toBe(false);
        expect(stream.publishing(T0 + 4000)).toBe(true);
        expect(stream.publishing(T0 + 70_000)).toBe(false);
        stream.tweak({ reset: true });
        expect(() => stream.tweak({ fail: {} })).toThrow(/takes no tweak fail/);
    });

    test("a frozen mock publishes nothing", async () => {
        const meter = plant.mock("mqtt-4")!;
        const before = meter.status().delivered;
        meter.freeze(true);
        await meter.on_tick(T0 + 5000);
        expect(meter.status()).toMatchObject({ frozen: true, delivered: before });
        meter.freeze(false);
        await meter.on_tick(T0 + 10_000);
        expect(meter.status()).toMatchObject({ frozen: false, delivered: before + 1 });
    });
});

describe("live REST mocks", () => {
    let now = T0 + 200_000;
    const plant = new DemoPlant({ now: () => now, ticking: false, ports: PORTS });

    beforeAll(async () => {
        jest.spyOn(console, "log").mockImplementation(() => {});
        await plant.start(["rest-1", "rest-2"]);
    });
    afterAll(async () => {
        await plant.stop();
        jest.restoreAllMocks();
    });

    test("the oven serves its zones and status from the model", async () => {
        const zones = await request("GET", PORTS["rest-1"], "/oven/zones");
        expect(zones.status).toBe(200);
        expect(zones.json.zones.map((z: any) => z.pv)).toEqual(model.oven(now).zones);
        const status = await request("GET", PORTS["rest-1"], "/oven/status");
        expect(status.json).toEqual({ setpoint_c: 180, door_open: false, state_code: 2 });
        expect((await request("GET", PORTS["rest-1"], "/oven/nothing")).status).toBe(404);
        expect((await request("GET", PORTS["rest-1"], "/zones")).status).toBe(404);
    });

    test("a failure on one path leaves the others alone and ends on time", async () => {
        const env = plant.mock("rest-2") as LiveHttp;
        env.tweak({ fail: { path: "/climate", status: 500, seconds: 60 } });
        expect((await request("GET", PORTS["rest-2"], "/env/climate")).status).toBe(500);
        const air = await request("GET", PORTS["rest-2"], "/env/air");
        expect(air.status).toBe(200);
        expect(air.json).toEqual(model.hall_air(now));
        expect(env.status().tweaks.fails["/climate"].status).toBe(500);

        now += 60_000;
        const climate = await request("GET", PORTS["rest-2"], "/env/climate");
        expect(climate.status).toBe(200);
        expect(climate.json).toEqual(model.hall_climate(now));
        expect(env.status().tweaks).toBeUndefined();
        expect(() => env.tweak({ fail: { path: "/nowhere" } })).toThrow(/no path/);
    });

    test("freeze holds the values and a set body until the thaw", async () => {
        const oven = plant.mock("rest-1") as LiveHttp;
        const held = now;
        oven.freeze(true);
        now += 30_000;
        const zones = await request("GET", PORTS["rest-1"], "/oven/zones");
        expect(zones.json.zones.map((z: any) => z.pv)).toEqual(model.oven(held).zones);
        await oven.set("/oven/status", { state_code: 7 });
        expect((await request("GET", PORTS["rest-1"], "/oven/status")).json)
            .toEqual({ state_code: 7 });
        oven.freeze(false);
        expect((await request("GET", PORTS["rest-1"], "/oven/status")).json.state_code)
            .toBe(model.oven(now).state_code);
    });

    test("an event shows in the next response", async () => {
        plant.event("oven_fault", 20);
        expect((await request("GET", PORTS["rest-1"], "/oven/status")).json.state_code).toBe(9);
        now += 20_000;
        expect((await request("GET", PORTS["rest-1"], "/oven/status")).json.state_code)
            .not.toBe(9);
    });
});

describe("demo control routes", () => {
    let now = T0 + 50_000;
    const plant = new DemoPlant({ now: () => now, ticking: false, ports: PORTS });
    let server: http.Server;

    beforeAll(async () => {
        jest.spyOn(console, "log").mockImplementation(() => {});
        await plant.start(["mqtt-1", "mqtt-3", "rest-2"]);
        server = await control_server(plant.mocks, CONTROL, demo_routes(plant));
    });
    afterAll(async () => {
        await new Promise(r => server.close(r));
        await plant.stop();
        jest.restoreAllMocks();
    });

    test("POST /model injects an event, and GET /model shows it", async () => {
        const res = await request("POST", CONTROL, "/model", { event: "cnc_alarm", seconds: 20 });
        expect(res.status).toBe(200);
        expect(res.json).toEqual({
            event: "cnc_alarm",
            start: new Date(now).toISOString(),
            end: new Date(now + 20_000).toISOString(),
        });
        const got = await request("GET", CONTROL, "/model");
        expect(got.json.cnc.mode).toBe(40);
        expect(got.json.plc.stack).toBe(4);
        expect(got.json.events).toHaveLength(1);

        expect((await request("POST", CONTROL, "/model", { event: "flood", seconds: 5 })).status)
            .toBe(400);
        expect((await request("POST", CONTROL, "/model", { event: "estop", seconds: -1 })).status)
            .toBe(400);
    });

    test("POST /mocks/<id>/tweak changes one mock", async () => {
        const res = await request("POST", CONTROL, "/mocks/mqtt-1/tweak",
            { capture: { seconds: 15 }, offset: 0.6 });
        expect(res.status).toBe(200);
        expect(res.json[0].tweaks).toMatchObject({
            capture_until: new Date(now + 15_000).toISOString(), offset: 0.6, skew_ms: 0,
        });
        const fail = await request("POST", CONTROL, "/mocks/rest-2/tweak",
            { fail: { path: "/climate", status: 500, seconds: 60 } });
        expect(fail.json[0].tweaks.fails["/climate"].status).toBe(500);
        expect((await request("POST", CONTROL, "/mocks/rest-2/tweak", { capture: {} })).status)
            .toBe(400);
        expect((await request("POST", CONTROL, "/mocks/nope/tweak", {})).status).toBe(404);
        await request("POST", CONTROL, "/mocks/mqtt-1/tweak", { reset: true });
    });

    test("the rig's own controls still work", async () => {
        const status = await request("GET", CONTROL, "/status");
        expect(status.json.map((s: any) => s.id)).toEqual(DEMO_MOCKS.map(m => m.id));
        expect(status.json.every((s: any) => typeof s.delivered == "number")).toBe(true);

        const drop = await request("POST", CONTROL, "/mocks/mqtt-3/drop?seconds=1");
        expect(drop.status).toBe(200);
        expect(drop.json[0].dropped_until).toBeDefined();

        expect((await request("POST", CONTROL, "/mocks/mqtt-3/freeze")).json[0].frozen).toBe(true);
        expect((await request("POST", CONTROL, "/mocks/mqtt-3/thaw")).json[0].frozen).toBe(false);

        expect((await request("POST", CONTROL, "/mocks/rest-2/stop")).json[0].running).toBe(false);
        expect((await request("POST", CONTROL, "/mocks/rest-2/start")).json[0].running).toBe(true);
        expect((await request("GET", PORTS["rest-2"], "/env/air")).status).toBe(200);
    });
});

describe("live OPC UA mock", () => {
    let now = T0 + 100_000;
    const plant = new DemoPlant({
        now: () => now, ticking: false, ports: PORTS, advertise: "127.0.0.1",
    });

    beforeAll(() => { jest.spyOn(console, "log").mockImplementation(() => {}); });
    afterAll(async () => {
        await plant.stop();
        jest.restoreAllMocks();
    });

    test("every node is set from the model on start, on change, and again after a restart", async () => {
        const m1 = plant.mock("opcua-2") as LiveOpcua;
        await plant.start(["opcua-2"]);
        const client = OPCUAClient.create({
            endpointMustExist: false,
            connectionStrategy: { maxRetry: 0 },
        });
        const read = async (session: any, node: string) =>
            (await session.read({ nodeId: node, attributeId: AttributeIds.Value })).value.value;
        try {
            await client.connect(`opc.tcp://127.0.0.1:${PORTS["opcua-2"]}`);
            let session = await client.createSession();
            const want = model.cnc(now);
            expect(await read(session, "ns=2;s=M1.Parts")).toBe(want.parts);
            expect(await read(session, "ns=2;s=M1.Mode")).toBe(10);
            expect(await read(session, "ns=2;s=M1.Program")).toBe(1042);

            /* One tick sets only the nodes that changed. */
            const before = m1.status().delivered;
            /* Cycle second 1: mode, load and spindle speed change. */
            await m1.on_tick(T0 + 121_000);
            expect(m1.status().delivered - before).toBe(3);
            expect(await read(session, "ns=2;s=M1.Mode")).toBe(20);
            await session.close();
            await client.disconnect();

            /* A restart rebuilds the nodes from the starting values, and
             * the resync puts the model's back. */
            now = T0 + 5 * model.CYCLE_MS + 95_000;
            await m1.stop();
            await m1.start();
            await client.connect(`opc.tcp://127.0.0.1:${PORTS["opcua-2"]}`);
            session = await client.createSession();
            expect(await read(session, "ns=2;s=M1.Parts")).toBe(model.cnc(now).parts);
            expect(await read(session, "ns=2;s=M1.Parts")).toBe(want.parts + 5);
            await session.close();
        }
        finally {
            await client.disconnect();
        }
    }, 60_000);

    test("the robot's nodes follow the curve", async () => {
        const r1 = plant.mock("opcua-1") as LiveOpcua;
        await plant.start(["opcua-1"]);
        const pos = () => r1.inner.vars.get("ns=2;s=R1.J1.Pos")!.readValue().value.value;
        expect(pos()).toBe(model.robot(second(now)).joints[0]);
        await r1.on_tick(T0 + 105_000);
        expect(pos()).toBe(model.robot(T0 + 105_000).joints[0]);
        r1.freeze(true);
        await r1.on_tick(T0 + 106_000);
        expect(pos()).toBe(model.robot(T0 + 105_000).joints[0]);
        now = T0 + 107_000;
        r1.freeze(false);
        await until(() => pos() == model.robot(now).joints[0], "the resync after a thaw");
    }, 60_000);
});

describe("demo manifests", () => {
    test("one pod serves every mock port and the control port", () => {
        const list = demo_manifests("acs-rig-mocks:test");
        const [ns, dep, svc] = list.items as any[];
        expect(ns.metadata.name).toBe("acs-demo");
        const c = dep.spec.template.spec.containers[0];
        expect(c.args).toEqual(["run-mocks", "--demo", "cell4", "--advertise",
            "demo-plant.acs-demo.svc.cluster.local"]);
        expect(c.imagePullPolicy).toBe("IfNotPresent");
        expect(c.resources.limits.memory).toBe("1Gi");
        expect(c.volumeMounts[0].mountPath).toBe("/tmp");
        expect(svc.metadata.name).toBe("demo-plant");
        expect(svc.spec.ports.map((p: any) => p.port).sort((a: number, b: number) => a - b))
            .toEqual([1883, 1884, 1885, 1886, 1887, 4840, 4841, 8080, 8081, 9000]);
    });
});

function second (t: number) {
    return Math.floor(t / 1000) * 1000;
}
