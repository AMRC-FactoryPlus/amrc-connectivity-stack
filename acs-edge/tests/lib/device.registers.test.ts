/*
 * ACS Edge Agent
 * A numeric metric read from an array of 16-bit registers, and a String
 * metric given an array, through the device as configured
 * Copyright 2026 University of Sheffield
 *
 * A split OPC UA driver sends an array node's slice as a JSON array.
 * A FANUC robot keeps Modbus-style registers in Int16 arrays, with a
 * REAL as two registers, low word first. The metric's type carries the
 * byte order, as an origin map's FloatLE does, and the device joins the
 * registers in that order. An array the metric can't be read from is
 * logged once, and the device's other metrics carry on.
 */

import { reHashConf } from "../../utils/FormatConfig";
import { Device } from "../../lib/device";

const TS = 1_763_380_800_123;

function make_device (tags: any[]) {
    const conf = reHashConf({ deviceConnections: [{
        name: "c", connType: "Driver", payloadFormat: "JSON",
        devices: [{ deviceId: "D", pubInterval: 0, payloadFormat: "JSON",
            templates: [], tags }],
    }] });
    const published: { name: string, value: any }[] = [];
    const dev = new Device({} as any, {} as any, {
        deviceId: "D", pollInt: 1e9, pubInterval: 0, templates: [],
        metrics: conf.deviceConnections[0].devices[0].metrics,
        payloadFormat: "JSON",
    } as any);
    (dev as any)._publishDData = (ms: any[]) =>
        published.push(...ms.map(m => ({ name: m.name, value: m.value })));
    return { dev, published };
}

const tag = (Name: string, type: string, address: string) =>
    ({ Name, type, method: "GET", address, value: null, recordToDB: true });

/* What edge-opcua publishes for one address. */
const data = (value: any) =>
    Buffer.from(JSON.stringify({ value, timestamp: TS }));

const logs: string[] = [];
beforeAll(() => {
    jest.useFakeTimers("modern");
    jest.spyOn(console, "log").mockImplementation((...a: any[]) => { logs.push(a.join(" ")); });
});
afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});
beforeEach(() => { logs.length = 0; });

describe("a numeric metric read from 16-bit registers", () => {
    test("FloatLE joins the registers low word first", () => {
        const { dev, published } = make_device([
            tag("J7_Encoder", "FloatLE", "ns=1;i=304[221:222]")]);
        dev._handleData({ "ns=1;i=304[221:222]": data([9416, 17842]) }, true);
        expect(published).toEqual([{ name: "J7_Encoder", value: 5700.59765625 }]);
    });

    test("FloatBE and Int32BE join them high word first", () => {
        const { dev, published } = make_device([
            tag("f", "FloatBE", "a"), tag("i", "Int32BE", "b")]);
        dev._handleData({ a: data([17842, 9416]) }, true);
        dev._handleData({ b: data([1, 0]) }, true);
        expect(published).toEqual([
            { name: "f", value: 5700.59765625 },
            { name: "i", value: 65536 },
        ]);
    });

    test("signed registers, as an Int16 array sends them, read the same", () => {
        const { dev, published } = make_device([tag("q", "FloatLE", "a")]);
        dev._handleData({ a: data([-13372, -15802]) }, true);
        expect(published).toEqual([{ name: "q", value: Math.fround(-49.698989868164062) }]);
    });

    test("an array of the wrong length is logged once and the other addresses carry on", () => {
        const { dev, published } = make_device([
            tag("bad", "FloatLE", "a"), tag("good", "Int16", "b")]);
        for (let i = 0; i < 3; i++) {
            dev._handleData({ a: data([1, 2, 3]) }, true);
            dev._handleData({ b: data(7 + i) }, true);
        }
        expect(published).toEqual([
            { name: "good", value: 7 },
            { name: "good", value: 8 },
            { name: "good", value: 9 },
        ]);
        const said = logs.filter(l => /address a/.test(l));
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(/Device D: metric bad on address a gets no value: it is Float, which takes 2 16-bit registers, but the value is an array of 3/);
    });
});

describe("a metric that can't be read from its registers", () => {
    test("does not stop the other metrics on its address", () => {
        const { dev, published } = make_device([
            { ...tag("bad", "FloatLE", "a"), path: "$.regs" },
            { ...tag("good", "Double", "a"), path: "$.v" }]);
        dev._handleData({ a: Buffer.from(JSON.stringify({ regs: [1, 2, 3], v: 2.5 })) }, true);
        expect(published).toEqual([{ name: "good", value: 2.5 }]);
        expect(logs.filter(l => /metric bad/.test(l))).toHaveLength(1);
    });
});

describe("a String metric given an array", () => {
    test("gets no value, says so once, and leaves the address's other metrics alone", () => {
        const { dev, published } = make_device([
            tag("Alarm", "String", "a"),
            { ...tag("First", "String", "a"), path: "$.value[0]" }]);
        for (let i = 0; i < 3; i++)
            dev._handleData({ a: data(["SRVO-003 Deadman switch released", "(null)"]) }, true);
        expect(published).toEqual([
            { name: "First", value: "SRVO-003 Deadman switch released" }]);
        const said = logs.filter(l => /metric Alarm/.test(l));
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(/Device D: metric Alarm on address a gets no value: it is a String but the payload gives it an array/);
    });
});
