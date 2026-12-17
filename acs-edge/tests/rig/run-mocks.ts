/*
 * ACS Edge Agent
 * Split-driver cluster rig: run the mock devices of a rig
 * Copyright 2026 University of Sheffield
 *
 *   run-mocks --rig <rig.json[.gz]> --protocol <OPC UA|MQTT|REST|UDP>
 *       [--only <id,...>] [--advertise <host>] [--udp-target <host>]
 *       [--control-port <n>]
 *   run-mocks --demo cell4 --advertise <host> [--only <id,...>]
 *       [--control-port <n>]
 *
 * Synthesises each connection's fixture from its config, starts one
 * mock per connection of the protocol, and serves a small control API
 * on the control port. With `--demo cell4` it runs every mock of the
 * Edge Agent demo's plant instead (see mocks/live.ts), with no rig.
 * `--advertise` is then required, because the OPC UA servers would
 * otherwise advertise the pod's host name, which the OPC UA client
 * cannot resolve. The control API is:
 *
 *   GET  /status            every mock's status as JSON
 *   POST /mocks/<id>/stop   stop one mock (its device goes offline)
 *   POST /mocks/<id>/start  start it again
 *   POST /stop, /start      all of them
 *
 * and, on OPC UA, MQTT and REST mocks, for the reconnect checks:
 *
 *   POST /mocks/<id>/freeze          hold every value where it is
 *   POST /mocks/<id>/thaw            go back to the replay
 *   POST /mocks/<id>/set             change one address once; the body
 *                                    is {"address": ..., "value": ...}
 *   POST /mocks/<id>/drop?seconds=n  cut the clients' connections and
 *                                    refuse new ones for n seconds
 *                                    (default 30), server left running
 *
 * and, for the demo:
 *
 *   POST /mocks/<id>/tweak  the body holds any of capture, offset,
 *                           skew_ms, flicker, fail and reset
 *   POST /model             inject an event into the plant model; the
 *                           body is {"event": <name>, "seconds": n}
 *                           with the events cnc_alarm, estop,
 *                           guard_open and oven_fault
 *   GET  /model             the model's values now, and the events
 */

import http from "http";

import { MockOpts, control, make_mock } from "./mocks/index.js";
import { ControlRoutes, DemoPlant, demo_routes } from "./mocks/live.js";
import type { Mock } from "./mocks/mock.js";
import { CONTROL_PORT, Protocol, PROTOCOLS, Rig, RigConnection, read_rig } from "./rig.js";

function read_body (req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", c => body += c);
        req.on("end", () => resolve(body));
        req.on("error", reject);
    });
}

/* Serve the control API, trying `routes` first if given. Returns the
 * server. */
export function control_server (mocks: Mock[], port: number,
    routes?: ControlRoutes): Promise<http.Server>
{
    const by_id = new Map(mocks.map(m => [m.conn.id, m]));
    const srv = http.createServer(async (req, res) => {
        const reply = (st: number, body: any) => {
            res.writeHead(st, { "Content-Type": "application/json" });
            res.end(JSON.stringify(body, null, 1) + "\n");
        };
        try {
            const url = req.url ?? "";
            const body = req.method == "POST" ? await read_body(req) : "";
            const extra = await routes?.(req.method ?? "", url, body);
            if (extra) return reply(extra.status, extra.body);
            if (req.method == "GET" && url == "/status")
                return reply(200, mocks.map(m => m.status()));
            if (req.method != "POST") return reply(404, { error: "not found" });

            const one = url.match(/^\/mocks\/([^/]+)\/(freeze|thaw|set|drop)(?:\?(.*))?$/);
            if (one) {
                const x = by_id.get(one[1]);
                if (!x) return reply(404, { error: "not found" });
                await control(x, one[2], new URLSearchParams(one[3] ?? ""), body);
                return reply(200, [x.status()]);
            }

            let m = url.match(/^\/mocks\/([^/]+)\/(stop|start)$/);
            const which = m ? [by_id.get(m[1])] : mocks;
            const action = m?.[2] ?? url.match(/^\/(stop|start)$/)?.[1];
            if (!action || which.some(x => !x))
                return reply(404, { error: "not found" });
            for (const x of which as Mock[]) {
                console.log("%s %s (%s)", action == "stop" ? "Stopping" : "Starting",
                    x.conn.id, x.conn.name);
                await (action == "stop" ? x.stop() : x.start());
            }
            reply(200, (which as Mock[]).map(x => x.status()));
        }
        catch (e: any) {
            reply(500, { error: String(e?.message ?? e) });
        }
    });
    return new Promise((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(port, () => resolve(srv));
    });
}

/* Start every mock of `proto` in the rig, or those in `only`. */
export async function start_mocks (rig: Rig, proto: Protocol,
    opts: MockOpts & { only?: string[] } = {})
{
    const conns = rig.connections.filter(c => c.protocol == proto
        && (!opts.only || opts.only.includes(c.id)));
    const mocks: Mock[] = [];
    for (const c of conns) {
        const t0 = Date.now();
        const mock = make_mock(rig, c, opts);
        await mock.start();
        mocks.push(mock);
        console.log("Started %s on port %d for %s/%s (%d ms to synthesise and start)",
            c.id, c.port, c.node, c.name, Date.now() - t0);
    }
    return mocks;
}

function parse_args (argv: string[]) {
    const opts: { [k: string]: string } = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--")) throw new Error(`Unexpected argument ${a}`);
        opts[a.slice(2)] = argv[++i];
    }
    return opts;
}

/* Run the demo plant until a signal stops it. */
async function demo (args: { [k: string]: string }) {
    if (args.demo != "cell4" || !args.advertise) {
        console.error("Usage: run-mocks --demo cell4 --advertise <host> "
            + "[--only id,...] [--control-port n]");
        process.exit(2);
    }
    const plant = new DemoPlant({ advertise: args.advertise });
    await plant.start(args.only?.split(","));
    const port = Number(args["control-port"] ?? CONTROL_PORT);
    const mocks = plant.mocks.filter(m => m.running);
    await control_server(mocks, port, demo_routes(plant));
    console.log("Demo plant running %d mocks; control API on port %d", mocks.length, port);

    const shutdown = async () => {
        console.log("Stopping");
        await plant.stop();
        process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
}

async function main () {
    const args = parse_args(process.argv.slice(2));
    if (args.demo != undefined) return demo(args);
    const proto = args.protocol as Protocol;
    if (!args.rig || !PROTOCOLS.includes(proto)) {
        console.error("Usage: run-mocks --rig <rig.json> --protocol <OPC UA|MQTT|REST|UDP> "
            + "[--only id,...] [--advertise host] [--udp-target host] [--control-port n]\n"
            + "       run-mocks --demo cell4 --advertise <host> [--only id,...] [--control-port n]");
        process.exit(2);
    }
    const rig = read_rig(args.rig);
    const mocks = await start_mocks(rig, proto, {
        only:       args.only?.split(","),
        advertise:  args.advertise,
        udp_target: args["udp-target"],
    });
    if (!mocks.length) {
        console.error("No %s connections in this rig", proto);
        process.exit(1);
    }
    const port = Number(args["control-port"] ?? CONTROL_PORT);
    await control_server(mocks, port);
    console.log("%d %s mocks running; control API on port %d", mocks.length, proto, port);

    const shutdown = async () => {
        console.log("Stopping");
        await Promise.all(mocks.map(m => m.stop().catch(() => {})));
        process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
}

/* Not a top-level await, so the tests can import this module. */
if (process.argv[1]?.match(/run-mocks\.[jt]s$/))
    main().catch(e => {
        console.error(e);
        process.exit(1);
    });
