/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/*
 * A client that goes away while its shared history read runs must free
 * the read's InfluxDB query slot at once, not when the read ends.
 */

import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { History } from "../lib/history.js";
import { routes } from "../lib/routes.js";
import { InFlight } from "../lib/share.js";
import type { ObjectTree } from "../lib/object-tree.js";
import { countQueryApi } from "./helpers/influx-csv.js";

const ROW = { _value: 1, _time: "2026-11-01T00:00:01.000Z" };
const objectTree = {
    isReady: () => true,
    getObject: (id: string) => ({ elementId: id, isComposition: false, parentId: null }),
    getMetricMeta: () => ({
        topLevelInstanceUuid: "dev", metricPath: "", metricName: "M0",
        sparkplugType: "Double", typeSuffix: "d",
    }),
    unsDeviceSegment: () => "dev",
} as unknown as ObjectTree;

async function until(done: () => boolean, tries = 500): Promise<void> {
    for (let i = 0; i < tries && !done(); i++) await new Promise(r => setTimeout(r, 5));
}

describe("a shared history read", () => {
    it("stops when its only client leaves, and runs on while another waits", async () => {
        const history = new History({
            influxUrl: "http://influx.invalid", influxToken: "", influxOrg: "o",
            influxBucket: "b", objectTree,
        });
        const countApi = countQueryApi(() => [ROW]);
        (history as any).queryApi = { collectRows: (q: string) => countApi.collectRows(q) };
        /* A read that never ends unless its signal aborts. */
        const signals: AbortSignal[] = [];
        (history as any).streamHistory = async function* (...args: any[]) {
            const signal: AbortSignal = args[3].signal;
            signals.push(signal);
            await new Promise<void>(r => signal.addEventListener("abort", () => r(), { once: true }));
        };

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { (req as any).auth = "test@REALM"; next(); });
        routes({ objectTree, access: { grants: async () => ({ all: true }), visible: () => undefined } as any,
            history, valueCache: {} as any, subscriptions: {} as any })(app);
        let closed = 0, joined = 0;
        const read = InFlight.prototype.read;
        InFlight.prototype.read = function (this: InFlight, ...args: any[]) {
            joined++;
            return (read as any).apply(this, args);
        } as typeof read;
        const server = http.createServer((req, res) => {
            res.once("close", () => { closed++; });
            app(req, res);
        }).listen(0);
        await new Promise(r => server.once("listening", r));
        const client = () => {
            const req = http.request({
                port: (server.address() as AddressInfo).port, method: "POST",
                path: "/v1/objects/history", headers: { "content-type": "application/json" },
            });
            req.on("error", () => {});
            req.end(JSON.stringify({ elementIds: ["m0"],
                startTime: "2026-11-01T00:00:00Z", endTime: "2026-11-02T00:00:00Z" }));
            return req;
        };

        try {
            const a = client();
            await until(() => signals.length === 1);
            const b = client();
            await until(() => joined === 2);
            expect(signals).toHaveLength(1);

            a.destroy();
            await until(() => closed === 1);
            expect(signals[0].aborted).toBe(false);

            b.destroy();
            await until(() => signals[0].aborted);
            expect(signals[0].aborted).toBe(true);
        } finally {
            InFlight.prototype.read = read;
            server.closeAllConnections?.();
            server.close();
        }
    });
});
