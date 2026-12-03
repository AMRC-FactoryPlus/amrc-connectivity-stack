/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* The payload a split driver sends when it has already decoded a value,
 * as edge-sim does and as a split OPC UA driver will:
 *
 *     {"value": v, "timestamp": ms}
 *
 * The device uses payloadFormat JSON and the metric has an empty path.
 * These tests pin down how each Sparkplug type survives the trip from
 * that payload, through the agent's parser, to a Sparkplug payload and
 * back. docs/reference/edge-driver-protocol.md records the results. */

import Long from "long";
import * as sparkplug from "sparkplug-payload";

import {
    byteOrder, parseTimeStampFromPayload, parseValueFromPayload,
    serialisationType, sparkplugDataType, sparkplugMetric,
} from "../../../lib/helpers/typeHandler";

const SpB = sparkplug.get("spBv1.0")!;
const TS = 1_763_380_800_123;

function metric (type: sparkplugDataType, path = ""): sparkplugMetric {
    return {
        name: "m", type, value: null,
        properties: {
            method:     { type: sparkplugDataType.string, value: "GET" },
            address:    { type: sparkplugDataType.string, value: "addr" },
            path:       { type: sparkplugDataType.string, value: path },
        },
    } as sparkplugMetric;
}

function driverPayload (value: any) {
    return Buffer.from(JSON.stringify({ value, timestamp: TS }));
}

/* What the agent makes of the payload. */
function parse (type: sparkplugDataType, value: any) {
    const m = metric(type);
    const buf = driverPayload(value);
    return {
        value:      parseValueFromPayload(buf, m, serialisationType.JSON),
        timestamp:  parseTimeStampFromPayload(buf, m, serialisationType.JSON),
    };
}

/* Encode as the Sparkplug client does and decode again. */
function sparkplugTrip (type: sparkplugDataType, value: any) {
    const enc = SpB.encodePayload({
        timestamp: TS,
        metrics: [{ name: "m", type, value } as any],
    });
    return SpB.decodePayload(enc).metrics![0].value;
}

function plain (v: any) {
    return Long.isLong(v) ? (v as Long).toNumber() : v;
}

describe("Split driver JSON payload with an empty path", () => {
    it("reads payload.value and $.timestamp", () => {
        expect(parse(sparkplugDataType.double, 21.5))
            .toEqual({ value: 21.5, timestamp: TS });
    });

    it("converts a timestamp in seconds to ms", () => {
        const m = metric(sparkplugDataType.double);
        const buf = Buffer.from(JSON.stringify({ value: 1, timestamp: 1_763_380_800 }));
        expect(parseTimeStampFromPayload(buf, m, serialisationType.JSON))
            .toBe(1_763_380_800_000);
    });

    it.each([
        ["Int8",    sparkplugDataType.int8,     -128],
        ["Int16",   sparkplugDataType.int16,    -32768],
        ["Int32",   sparkplugDataType.int32,    -2147483648],
        ["Int64",   sparkplugDataType.int64,    -9007199254740991],
        ["UInt8",   sparkplugDataType.uInt8,    255],
        ["UInt16",  sparkplugDataType.uInt16,   65535],
        ["UInt32",  sparkplugDataType.uInt32,   4294967295],
        ["UInt64",  sparkplugDataType.uInt64,   9007199254740991],
        ["Float",   sparkplugDataType.float,    1.5],
        ["Double",  sparkplugDataType.double,   0.1 + 0.2],
        ["Boolean true", sparkplugDataType.boolean, true],
        ["Boolean false", sparkplugDataType.boolean, false],
        ["String",  sparkplugDataType.string,   "héllo/wörld"],
        ["DateTime as ms", sparkplugDataType.dateTime, TS],
    ])("round-trips %s", (_, type, value) => {
        const got = parse(type, value).value;
        expect(got).toBe(value);
        expect(plain(sparkplugTrip(type, got))).toBe(value);
    });

    it("turns a DateTime ISO string into ms", () => {
        const got = parse(sparkplugDataType.dateTime, new Date(TS).toISOString()).value;
        expect(got).toBe(TS);
        expect(plain(sparkplugTrip(sparkplugDataType.dateTime, got))).toBe(TS);
    });

    it("parses numbers sent as strings", () => {
        expect(parse(sparkplugDataType.int32, "42").value).toBe(42);
        expect(parse(sparkplugDataType.double, "2.5").value).toBe(2.5);
        expect(parse(sparkplugDataType.boolean, "false").value).toBe(false);
    });

    /* Known limits, written into the spec. */
    it("loses Int64 precision beyond 2^53, as a number or a string", () => {
        /* 2^53 + 1 has no exact double, so it comes out as 2^53. */
        expect(parse(sparkplugDataType.int64, "9007199254740993").value)
            .toBe(9007199254740992);
        const buf = Buffer.from('{"value": 9007199254740993}');
        expect(parseValueFromPayload(buf, metric(sparkplugDataType.int64),
            serialisationType.JSON)).toBe(9007199254740992);
    });

    it("rounds a Float to 32 bits in Sparkplug", () => {
        const got = parse(sparkplugDataType.float, 0.1).value;
        expect(got).toBe(0.1);
        expect(sparkplugTrip(sparkplugDataType.float, got))
            .toBe(Math.fround(0.1));
    });

    it("cannot carry NaN or Infinity, which JSON writes as null", () => {
        expect(parse(sparkplugDataType.double, NaN).value).toBeNull();
        expect(parse(sparkplugDataType.double, Infinity).value).toBeNull();
    });
});

/* A slice of an OPC UA Int16 or UInt16 array holding Modbus-style
 * registers, such as a FANUC robot's holding registers, where a REAL
 * is two registers with the low word first. The registers are joined
 * in the metric's byte order. */
describe("Split driver JSON payload of 16-bit registers", () => {
    function registers (type: sparkplugDataType, value: any, order?: byteOrder, path = "") {
        const m = metric(type, path);
        if (order)
            m.properties!.endianness = { type: sparkplugDataType.uInt16, value: order };
        const buf = path
            ? Buffer.from(JSON.stringify({ value }))
            : driverPayload(value);
        return parseValueFromPayload(buf, m, serialisationType.JSON);
    }
    const { littleEndian: LE, bigEndian: BE } = byteOrder;

    it("reads a Float with the low word first when little-endian", () => {
        expect(registers(sparkplugDataType.float, [9416, 17842], LE))
            .toBe(5700.59765625);
    });

    it("reads a Float with the high word first when big-endian", () => {
        expect(registers(sparkplugDataType.float, [17842, 9416], BE))
            .toBe(5700.59765625);
    });

    it("reads registers with no byte order as little-endian, as Buffer payloads do", () => {
        expect(registers(sparkplugDataType.float, [9416, 17842]))
            .toBe(5700.59765625);
    });

    it("takes a register signed or unsigned", () => {
        const signed = registers(sparkplugDataType.float, [-13372, -15802], LE);
        expect(signed).toBe(Math.fround(-49.698989868164062));
        expect(registers(sparkplugDataType.float, [52164, 49734], LE)).toBe(signed);
        expect(registers(sparkplugDataType.uInt16, [-1])).toBe(65535);
        expect(registers(sparkplugDataType.int16, [65535])).toBe(-1);
    });

    it.each([
        ["Int32 LE",  sparkplugDataType.int32,  [0, 1],         LE, 65536],
        ["Int32 BE",  sparkplugDataType.int32,  [1, 0],         BE, 65536],
        ["Int32 -1",  sparkplugDataType.int32,  [-1, -1],       LE, -1],
        ["UInt32",    sparkplugDataType.uInt32, [-1, -1],       BE, 4294967295],
        ["Double BE", sparkplugDataType.double, [16339, 13107, 13107, 13108], BE, 0.1 + 0.2],
        ["Int64 LE",  sparkplugDataType.int64,  [1, 0, 0, 0],   LE, 1n],
        ["UInt64 BE", sparkplugDataType.uInt64, [0, 0, 1, 0],   BE, 65536n],
    ])("reads %s", (_, type, regs, order, value) => {
        expect(registers(type, regs, order)).toBe(value);
    });

    it("reads registers found by a path", () => {
        expect(registers(sparkplugDataType.float, [9416, 17842], LE, "$.value"))
            .toBe(5700.59765625);
    });

    it("survives the trip through Sparkplug", () => {
        const got = registers(sparkplugDataType.float, [3858, 16918], LE);
        expect(sparkplugTrip(sparkplugDataType.float, got)).toBe(got);
    });

    it("refuses an array of the wrong length for the type", () => {
        expect(() => registers(sparkplugDataType.float, [1, 2, 3], LE))
            .toThrow("it is Float, which takes 2 16-bit registers, but the value is an array of 3");
        expect(() => registers(sparkplugDataType.int16, [], LE))
            .toThrow("it is Int16, which takes 1 16-bit register, but the value is an array of 0");
    });

    it.each([
        ["a fraction",      1.5,      "1.5"],
        ["too large",       65536,    "65536"],
        ["too small",       -32769,   "-32769"],
        ["a string",        "5",      '"5"'],
        ["a boolean",       true,     "true"],
        ["null",            null,     "null"],
    ])("refuses a register that is %s", (_, reg, shown) => {
        expect(() => registers(sparkplugDataType.float, [reg, 0], LE))
            .toThrow(`it is read from registers, but ${shown} is not a 16-bit register`);
    });
});
