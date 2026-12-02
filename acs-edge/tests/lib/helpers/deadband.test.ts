/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Deadbands: parsing the Deadband field, the comparison with the last
 * reported value, and the data path of a Device built from a config as
 * the Translator builds it. */

import { EventEmitter } from "events";
import Long from "long";
import { inside_deadband, parse_deadband } from "../../../lib/helpers/deadband";
import { Device } from "../../../lib/device";
import { SparkplugNode } from "../../../lib/sparkplugNode";
import { serialisationType, sparkplugDataType } from "../../../lib/helpers/typeHandler";
import { reHashConf } from "../../../utils/FormatConfig";

const sp = require("sparkplug-payload").get("spBv1.0");

function metric (over: any = {}, props: any = {}) {
    const prop = (value: any, type: string) => ({ value, type });
    return {
        name: "m", type: sparkplugDataType.double, value: 10,
        properties: {
            method: prop("GET", "String"),
            address: prop("a", "String"),
            deadband: prop("deadband" in props ? props.deadband : "1", "String"),
            engLow: prop(props.engLow, "Float"),
            engHigh: prop(props.engHigh, "Float"),
        },
        ...over,
    } as any;
}

describe("parse_deadband", () => {
    test("absolute values, as a string or a number", () => {
        expect(parse_deadband("0.5")).toBe(0.5);
        expect(parse_deadband(" 3.75 ")).toBe(3.75);
        expect(parse_deadband("1e-3")).toBe(0.001);
        expect(parse_deadband(2)).toBe(2);
    });

    test("a percentage is taken of the engineering range", () => {
        expect(parse_deadband("1.5%", 0, 200)).toBe(3);
        expect(parse_deadband("10 %", -50, 50)).toBe(10);
    });

    test("a percentage with no valid range is not usable", () => {
        expect(parse_deadband("1%")).toBeNull();
        expect(parse_deadband("1%", 0, undefined)).toBeNull();
        expect(parse_deadband("1%", null, 100)).toBeNull();
        expect(parse_deadband("1%", 100, 100)).toBeNull();
        expect(parse_deadband("1%", 100, 0)).toBeNull();
        expect(parse_deadband("%", 0, 100)).toBeNull();
    });

    test("unset, zero, negative and non-numeric give no deadband", () => {
        for (const spec of [undefined, null, "", "  ", "0", 0, "-1", -1,
                "abc", "1.5 units", NaN, Infinity, true, {}])
            expect(parse_deadband(spec, 0, 100)).toBeNull();
    });
});

describe("inside_deadband", () => {
    test("changes smaller than the deadband are inside it", () => {
        const m = metric();
        expect(inside_deadband(m, 10.5)).toBe(true);
        expect(inside_deadband(m, 9.01)).toBe(true);
    });

    test("a change of exactly the deadband, or more, is reported", () => {
        const m = metric();
        expect(inside_deadband(m, 11)).toBe(false);
        expect(inside_deadband(m, 9)).toBe(false);
        expect(inside_deadband(m, 25)).toBe(false);
    });

    test("a percentage deadband uses the engineering range", () => {
        const m = metric({}, { deadband: "5%", engLow: 0, engHigh: 100 });
        expect(inside_deadband(m, 14.9)).toBe(true);
        expect(inside_deadband(m, 15)).toBe(false);
    });

    test("no deadband means every change is reported", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        for (const deadband of [undefined, null, "", "0", "junk", "-2", "5%"])
            expect(inside_deadband(metric({}, { deadband }), 10.0001))
                .toBe(false);
        expect(inside_deadband({ ...metric(), properties: undefined }, 10.0001))
            .toBe(false);
        /* Unset and zero are not mistakes; the other three are */
        expect(warn).toHaveBeenCalledTimes(3);
        warn.mockRestore();
    });

    test("a deadband that cannot be used is warned about once", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
        const m = metric({}, { deadband: "half a degree" });
        for (const v of [10.1, 10.2, 10.3])
            expect(inside_deadband(m, v)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain("half a degree");
        warn.mockRestore();
    });

    test("the first value is always reported", () => {
        expect(inside_deadband(metric({ value: undefined }), 10)).toBe(false);
        expect(inside_deadband(metric({ value: null }), 10)).toBe(false);
    });

    test("non-numeric metrics ignore the deadband", () => {
        const str = metric({ type: sparkplugDataType.string, value: "10" });
        expect(inside_deadband(str, "10.5")).toBe(false);
        const bool = metric({ type: sparkplugDataType.boolean, value: false });
        expect(inside_deadband(bool, true)).toBe(false);
    });

    test("values that are not finite numbers are reported", () => {
        const m = metric();
        expect(inside_deadband(m, Infinity)).toBe(false);
        expect(inside_deadband(m, "10.5")).toBe(false);
        expect(inside_deadband(metric({ value: Infinity }), 10)).toBe(false);
    });

    test("64-bit values compare as numbers", () => {
        const m = metric({
            type: sparkplugDataType.int64, value: Long.fromNumber(1000),
        }, { deadband: "10" });
        expect(inside_deadband(m, Long.fromNumber(1005))).toBe(true);
        expect(inside_deadband(m, Long.fromNumber(1010))).toBe(false);
        expect(inside_deadband(m, BigInt(995))).toBe(true);
    });

    test("a numeric Deadband field works like a string", () => {
        const m = metric({}, { deadband: 0.5 });
        expect(inside_deadband(m, 10.4)).toBe(true);
        expect(inside_deadband(m, 10.5)).toBe(false);
    });
});

describe("Device data path", () => {
    class Conn extends EventEmitter {
        _type = "stub";
        startSubscription () {}
        readMetrics () {}
        writeMetrics () {}
        stopSubscription () {}
    }

    function stub_node () {
        const births: any[] = [];
        const datas: any[] = [];
        const client: any = new EventEmitter();
        client.connect = () => {};
        client.publishDeviceDeath = () => {};
        client.publishDeviceBirth = (id: string, p: any) => births.push([id, p]);
        client.publishDeviceData = (id: string, p: any) => datas.push([id, p]);
        const fplus: any = { MQTT: { basic_sparkplug_node: async () => client } };
        const node = new SparkplugNode(fplus, {
            address: { group: "G", node: "N", toString: () => "G/N" },
            uuid: "11111111-1111-4111-8111-111111111111",
        } as any);
        return { node, births, datas };
    }

    async function device (tags: any[], payloadFormat = serialisationType.JSON) {
        const base = { method: "GET", recordToDB: true };
        const conf = reHashConf({
            deviceConnections: [{
                name: "c", pollInt: 100, payloadFormat, delimiter: "",
                devices: [{
                    deviceId: "d1",
                    tags: tags.map(t => ({ ...base, ...t })),
                }],
            }],
        });
        const { node, births, datas } = stub_node();
        await node.init();
        node.isOnline = true;
        const dev = new Device(node, new Conn() as any, {
            deviceId: "d1", pollInt: 100, pubInterval: 0, templates: [],
            metrics: conf.deviceConnections[0].devices[0].metrics,
            payloadFormat,
        });
        dev._deviceConnected();
        await new Promise(r => setImmediate(r));
        /* The values of one metric, in the order they were published.
         * Data payloads name a metric by the alias its birth gave it.
         * Publishing is asynchronous, so wait for it first. */
        const published = async (name: string) => {
            await new Promise(r => setImmediate(r));
            const alias = births[0][1].metrics
                .find((m: any) => m.name == name).alias;
            return datas.flatMap(([, p]) => p.metrics
                .filter((m: any) => m.alias == alias)
                .map((m: any) => m.value));
        };
        /* Let the device's ready timer fire and stop itself */
        const settle = () => new Promise(r => setTimeout(r, 150));
        return { dev, births, published, settle };
    }

    test("a noisy signal only reports moves of the deadband or more", async () => {
        const { dev, published, settle } = await device([
            { Name: "temp", type: "DoubleLE", address: "t", deadBand: "0.5" },
            { Name: "raw", type: "DoubleLE", address: "r" },
        ]);
        const readings = [20, 20.1, 19.9, 20.4, 20.5, 20.6, 20.2, 20, 19.99, 30];
        for (const v of readings)
            dev._handleData({ t: v, r: v }, false);

        /* 20.5 is 0.5 from 20, and 20 is 0.5 from 20.5 */
        expect(await published("temp")).toEqual([20, 20.5, 20, 30]);
        expect(await published("raw")).toEqual(readings);
        await settle();
    });

    test("a slow drift is reported once it adds up to the deadband", async () => {
        const { dev, published, settle } = await device([
            { Name: "level", type: "Int32LE", address: "l", deadBand: "10" },
        ]);
        for (let v = 100; v <= 130; v += 3)
            dev._handleData({ l: v }, false);

        /* 100, 103 ... 130 */
        expect(await published("level")).toEqual([100, 112, 124]);
        await settle();
    });

    test("a percentage deadband uses Eng_Low and Eng_High", async () => {
        const { dev, published, settle } = await device([{
            Name: "pressure", type: "FloatLE", address: "p",
            deadBand: "1%", engLow: 0, engHigh: 250,
        }]);
        for (const v of [100, 101, 102.4, 102.5, 100.1, 100])
            dev._handleData({ p: v }, false);

        expect(await published("pressure")).toEqual([100, 102.5, 100]);
        await settle();
    });

    test("strings and booleans with a deadband report every change", async () => {
        const { dev, published, settle } = await device([
            { Name: "state", type: "String", address: "s", deadBand: "5" },
            { Name: "flag", type: "Boolean", address: "f", deadBand: "5" },
        ]);
        for (const v of ["1", "2", "2", "3"])
            dev._handleData({ s: v }, false);
        for (const v of [true, false, true])
            dev._handleData({ f: v }, false);

        expect(await published("state")).toEqual(["1", "2", "3"]);
        expect(await published("flag")).toEqual([true, false, true]);
        await settle();
    });

    test("batched JSON payloads apply the deadband to each item", async () => {
        const { dev, published, settle } = await device([{
            Name: "speed", type: "DoubleLE", address: "b", path: "$.v",
            deadBand: "2",
        }], serialisationType.JSONBatched);
        dev._handleData({
            b: JSON.stringify([
                { v: 50 }, { v: 51 }, { v: 52 }, { v: 51.5 }, { v: 49 },
            ]),
        }, true);

        expect(await published("speed")).toEqual([50, 52, 49]);
        await settle();
    });

    test("a numeric Deadband field applies and the birth still encodes", async () => {
        const { dev, births, published, settle } = await device([
            { Name: "temp", type: "DoubleLE", address: "t", deadBand: 0.5 },
        ]);
        expect(births.length).toBe(1);
        expect(() => sp.encodePayload({
            ...births[0][1],
            metrics: births[0][1].metrics.map((m: any) => ({
                ...m, value: m.value ?? null })),
        })).not.toThrow();

        for (const v of [1, 1.2, 1.5])
            dev._handleData({ t: v }, false);
        expect(await published("temp")).toEqual([1, 1.5]);
        await settle();
    });
});
