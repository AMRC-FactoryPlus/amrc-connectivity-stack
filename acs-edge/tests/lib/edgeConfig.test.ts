/*
 * ACS Edge Agent
 * The in-memory conversion to form 2 and the config loader, against
 * the fixture pairs the shared library is tested with
 * Copyright 2026 University of Sheffield
 */

import fs from "fs";
import path from "path";

import { config_form, load_config, to_form_2 } from "../../lib/edge-config";

const FIXTURES = path.resolve(__dirname,
    "../../../lib/js-service-client/test/fixtures/edge-config");

const C1 = "c0000000-0000-4000-8000-000000000001";
const C2 = "c0000000-0000-4000-8000-000000000002";

const fixtures = fs.readdirSync(FIXTURES)
    .filter(f => f.endsWith(".json"))
    .sort()
    .map(f => [f.replace(/\.json$/, ""),
        JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8"))] as [string, any]);

beforeAll(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterAll(() => jest.restoreAllMocks());

describe("The in-memory conversion, on the shared fixture pairs", () => {
    it("has every fixture pair", () => {
        expect(fixtures.map(f => f[0])).toEqual([
            "already-form-2", "duplicate-device", "empty",
            "no-uuid", "one-connection", "two-connections",
        ]);
    });

    /* The library leaves a config with an entry that has no UUID in
     * form 1. The agent converts it anyway, keying the entry by its
     * place, and the fixture's `edge` says what it gives. */
    it.each(fixtures)("%s converts as the library does", (_, f) => {
        const want = f.form2 === "same" ? f.old : f.form2 ?? f.edge;
        const before = JSON.stringify(f.old);
        const got = to_form_2(f.old);
        expect(got.config).toEqual(want);
        /* Key order too, so the stored and in-memory forms read the
         * same. */
        expect(JSON.stringify(got.config)).toEqual(JSON.stringify(want));
        expect(JSON.stringify(f.old)).toEqual(before);
        expect(got.problems.length > 0).toBe(f.problems.includes("duplicate-device"));
    });

    it.each(fixtures)("%s changes nothing when converted twice", (_, f) => {
        const once = to_form_2(f.old).config;
        expect(to_form_2(once).config).toEqual(once);
        expect(config_form(once)).toBe(f.old == null ? 1 : 2);
    });

    it.each(fixtures)("%s loads the same from either form", (_, f) => {
        const a = load_config(f.old);
        const b = load_config(to_form_2(f.old).config);
        expect(b.connections).toEqual(a.connections);
        expect(b.devices).toEqual(a.devices);
    });
});

describe("load_config", () => {
    function two_connection_config (extra: any = {}) {
        return {
            version: 2,
            sparkplug: {},
            connections: [
                { uuid: C1, name: "Controller", connType: "Driver", DriverDetails: {},
                    pollInt: 500, payloadFormat: "JSON" },
                { uuid: C2, name: "PLC", connType: "Driver", DriverDetails: {},
                    pollInt: 2000, payloadFormat: "Delimited String", delimiter: ";" },
            ],
            devices: [{
                deviceId: "Robot", templates: [], pubInterval: 0,
                connection: C1, connections: [C2], requiredConnections: [C2],
                tags: [
                    { Name: "A", type: "Int32", method: "GET", address: "a", path: "$.v" },
                    { Name: "B", type: "Int32", method: "GET", address: "a", path: "1",
                        connection: C2 },
                    { Name: "Static", type: "String", method: "", value: "s" },
                ],
                ...extra,
            }],
        };
    }

    const prop = (m: any, k: string) => m.properties?.[k]?.value;

    it("gives each read metric its connection, and a static one none", () => {
        const [d] = load_config(two_connection_config()).devices;
        expect(d.connection).toBe(C1);
        expect(d.connections).toEqual([C1, C2]);
        expect(d.required).toEqual([C2]);
        expect(d.active).toEqual([C1, C2]);
        expect(d.metricConnections).toEqual([C1, C2, undefined]);
        expect(d.payloadFormat).toBe("JSON");
        expect(d.pollInt).toBe(500);
    });

    it("puts the connection in the birth of a device with two active connections", () => {
        const [d] = load_config(two_connection_config()).devices;
        expect(d.metrics.map(m => prop(m, "connection"))).toEqual([C1, C2, undefined]);
    });

    it("puts no connection in the birth of a device that reads through one", () => {
        const cfg = two_connection_config();
        cfg.devices[0].tags.splice(1, 1);
        const [d] = load_config(cfg).devices;
        expect(d.active).toEqual([C1]);
        expect(d.metrics.map(m => prop(m, "connection"))).toEqual([undefined, undefined]);
    });

    it("makes a metric on a connection the config lacks null, and runs the rest", () => {
        const cfg = two_connection_config();
        cfg.devices[0].tags[1].connection = "c0000000-0000-4000-8000-00000000dead";
        const loaded = load_config(cfg);
        const [d] = loaded.devices;
        expect(d.metricConnections).toEqual([C1, null, undefined]);
        expect(d.metrics[1].isNull).toBe(true);
        expect(loaded.problems.join("\n")).toContain("B (c0000000-0000-4000-8000-00000000dead)");
    });

    it("does not run a device with no connection the config holds", () => {
        const loaded = load_config(two_connection_config({
            connection: "nope", connections: [],
        }));
        expect(loaded.devices).toEqual([]);
        expect(loaded.problems.join("\n")).toContain("not run");
    });

    it("refuses a repeated device id and runs the first", () => {
        const cfg: any = two_connection_config();
        cfg.devices.push({ ...cfg.devices[0], pubInterval: 99 });
        const loaded = load_config(cfg);
        expect(loaded.devices.map(d => d.pubInterval)).toEqual([0]);
        expect(loaded.problems.join("\n")).toContain("Device Robot is in the config twice");
    });

    it("ignores keys it does not know at every level", () => {
        const plain = load_config(two_connection_config());
        const cfg: any = two_connection_config({
            laterDeviceKey: true,
            derived: [{ name: "later", kind: "unknown" }],
        });
        cfg.laterTopLevel = { x: 1 };
        cfg.connections[0].laterConnectionKey = "x";
        cfg.devices[0].tags.forEach((t: any) => t.laterTagKey = 7);
        const loaded = load_config(cfg);
        expect(loaded.devices).toEqual(plain.devices);
        expect(loaded.connections.map(c => c.key)).toEqual([C1, C2]);
    });

    it("leaves out a disabled device, in either form, and keeps its connections", () => {
        const log = jest.spyOn(console, "log").mockImplementation(() => {});
        const loaded = load_config(two_connection_config({ enabled: false }));
        expect(loaded.devices).toEqual([]);
        expect(loaded.connections.map(c => c.key)).toEqual([C1, C2]);
        const form1 = load_config({ sparkplug: {}, deviceConnections: [{
            uuid: C1, name: "Controller", connType: "Driver", DriverDetails: {},
            pollInt: 500, payloadFormat: "JSON",
            devices: [
                { deviceId: "Off", enabled: false, tags: [] },
                { deviceId: "On", tags: [] },
            ] }] });
        expect(form1.devices.map(d => d.deviceId)).toEqual(["On"]);
        expect(log).toHaveBeenCalledWith("Device Off is disabled and will not publish.");
        log.mockRestore();
    });

    it("loads nothing from no config", () => {
        expect(load_config(null)).toEqual({ form: 1, connections: [], devices: [], problems: [],
            valid: false });
    });

    it("says a config it was given is valid, so derived metrics snapshots can be pruned", () => {
        expect(load_config({ version: 2, connections: [], devices: [] }).valid).toBe(true);
    });

    it("counts a direct read of a rule as a use of its connection", () => {
        const loaded = load_config({
            version: 2,
            connections: [
                { uuid: "c1", name: "A", connType: "Driver", driverId: "a", payloadFormat: "JSON" },
                { uuid: "c2", name: "B", connType: "Driver", driverId: "b", payloadFormat: "JSON" },
            ],
            devices: [{
                deviceId: "D", connection: "c1", connections: ["c2"], tags: [
                    { Name: "X", type: "Double", method: "GET", recordToDB: true,
                        derived: { Kind: "Scale", Inputs: {
                            t: { Address: "t", Type: "Double", Connection: "c2" } } } },
                ],
            }],
        });
        expect(loaded.devices[0].active).toEqual(["c2"]);
    });
});
