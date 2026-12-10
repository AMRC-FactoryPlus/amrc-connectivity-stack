/*
 * ACS Edge Agent
 * The shared fake driver broker and Sparkplug client behave as the
 * agent's code expects of the real ones
 * Copyright 2026 University of Sheffield
 */

import { DriverConnection } from "../../lib/devices/driver";
import { SparkplugNode } from "../../lib/sparkplugNode";
import { fake_fplus, FakeBroker, FakeSparkplugClient } from "./fakes";

describe("FakeBroker", () => {
    test("plays a driver's message to every listener, with the default id or another", () => {
        const broker = new FakeBroker({ id: "d1" });
        const a: any[] = [], b: any[] = [];
        broker.on("message", m => a.push(m));
        broker.on("message", m => b.push(m));
        broker.send("data", "7", "x");
        broker.status("UP", "d2");
        const plain = (m: any) => [m.id, m.msg, m.data, m.payload.toString()];
        expect(a.map(plain)).toEqual([["d1", "data", "7", "x"], ["d2", "status", undefined, "UP"]]);
        expect(b.map(plain)).toEqual(a.map(plain));
    });

    test("stops playing messages to a listener that is removed", () => {
        const broker = new FakeBroker();
        const got: any[] = [];
        const l = (m: any) => got.push(m);
        broker.on("message", l);
        broker.off("message", l);
        broker.send("data", "1", "x");
        expect(got).toEqual([]);
        expect(broker.listenerCount("message")).toBe(0);
    });

    test("keeps what the agent publishes, and sorts it by kind and driver", async () => {
        const broker = new FakeBroker();
        await broker.publish({ id: "drv", msg: "poll", payload: Buffer.from("1") });
        await broker.publish({ id: "drv", msg: "write", data: "a",
            payload: Buffer.from(JSON.stringify({ id: "w1", value: 5 })) });
        await broker.publish({ id: "other", msg: "poll", payload: Buffer.from("2") });
        expect(broker.polls().map(p => p.payload.toString())).toEqual(["1", "2"]);
        expect(broker.polls("other").map(p => p.payload.toString())).toEqual(["2"]);
        expect(broker.writes()).toEqual([{ addr: "a", id: "w1", value: 5 }]);
    });

    test("says which drivers confirm writes", () => {
        expect(new FakeBroker({ id: "d" }).confirms_writes("d")).toBe(false);
        const broker = new FakeBroker({ id: "d", confirms: true });
        expect(broker.confirms_writes("d")).toBe(true);
        expect(broker.confirms_writes("e")).toBe(false);
    });

    test("tells listeners when a driver subscribes to scout and leaves", () => {
        const broker = new FakeBroker({ id: "d" });
        const seen: [string, boolean][] = [];
        broker.on("scout", (id, on) => seen.push([id, on]));
        broker.subscribe();
        expect(broker.scouts("d")).toBe(true);
        broker.unsubscribe("d");
        expect(broker.scouts("d")).toBe(false);
        expect(seen).toEqual([["d", true], ["d", false]]);
    });

    test("counts starts and stops", async () => {
        const broker = new FakeBroker();
        await broker.start();
        await broker.stop();
        await broker.stop();
        expect([broker.started, broker.stopped]).toEqual([1, 2]);
    });

    test("carries a real driver connection through its handshake", async () => {
        const broker = new FakeBroker({ id: "drv" });
        const conn = new DriverConnection("Driver", { x: 1 }, "drv", broker.as_broker);
        const opened = new Promise(r => conn.once("open", r));
        conn.open();
        expect(broker.of("active").map(p => p.payload.toString())).toEqual(["ONLINE"]);

        broker.status("READY");
        expect(broker.of("conf")).toHaveLength(1);
        broker.status("UP");
        await opened;
        expect(conn.status).toBe("UP");
        conn.close();
        expect(broker.listenerCount("message")).toBe(0);
    });
});

describe("FakeSparkplugClient", () => {
    test("records what a real node publishes, and the options it asked for", async () => {
        const client = new FakeSparkplugClient();
        const { fplus, opts } = fake_fplus(client);
        const node = await new SparkplugNode(fplus, {
            address: { group: "G", node: "N" } as any,
            uuid: "11111111-2222-4333-8444-555555555555",
        } as any).init();
        expect(opts).toHaveLength(1);
        expect(client.of("connect")).toHaveLength(1);

        client.emit("connect");
        client.emit("birth");
        await new Promise(r => setImmediate(r));
        await node.publishDBirth("D", []);
        await node.publishDData("D", []);
        await node.publishDDeath("D");

        expect(client.calls.map(c => c[0]))
            .toEqual(["connect", "NBIRTH", "DBIRTH", "DDATA", "DDEATH"]);
        expect(client.payloads("NBIRTH")[0].metrics.length).toBeGreaterThan(0);
        expect(client.of("DBIRTH")[0][1]).toBe("D");
        await node.stop();
        expect(client.stopped).toBe(1);
    });
});
