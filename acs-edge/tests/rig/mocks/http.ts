/*
 * ACS Edge Agent
 * Split-driver cluster rig: a mock REST endpoint
 * Copyright 2026 University of Sheffield
 */

import http from "http";

import type { Fixture, HttpEvent } from "../../fixtures/drivers/fixture.js";
import type { RigConnection } from "../rig.js";
import { Mock, MockStatus, Sockets, record_write } from "./mock.js";

/* An HTTP server answering every address the connection reads with a
 * body of the same shape (JSON or XML) and content type.
 *
 * Each path serves the fixture event current at the time of the
 * request, taken in a loop over the fixture's length, so the values
 * change at the connection's poll interval however often it polls.
 * The golden harness's HTTP stub serves by poll count instead, which
 * a comparison needs and a long run doesn't.
 *
 * Requests must carry the source's base URL path in front of the
 * address. A connection with Basic auth must send the rig's
 * credentials or gets 401. Any other method is a write: the mock
 * records it and answers 200.
 *
 * `freeze` keeps serving the events current when it was called, and
 * `set` replaces one path's body until the mock is thawed.
 *
 * A `live` hook, if given, answers a GET first: it gets the path after
 * the base path and returns a response, or nothing to fall back on the
 * fixture. The demo's plant model serves its REST mocks this way. */
export interface LiveResponse {
    status:         number,
    content_type:   string,
    body:           string,
}

export type LiveHook = (path: string) => LiveResponse | undefined;

export class HttpMock implements Mock {
    conn:       RigConnection
    fixture:    Fixture
    paths:      Map<string, HttpEvent[]> = new Map()
    duration:   number
    server?:    http.Server
    started = 0
    delivered = 0
    refused = 0
    sockets = new Sockets()
    /* The fixture time held by `freeze`. */
    frozen_at?: number
    /* Bodies given by `set`. */
    bodies:     Map<string, string> = new Map()
    writes:     NonNullable<MockStatus["writes"]> = []
    live?:      LiveHook

    constructor (conn: RigConnection, fixture: Fixture, opts: { live?: LiveHook } = {}) {
        this.conn = conn;
        this.fixture = fixture;
        this.live = opts.live;
        for (const ev of fixture.events) {
            if (ev.type != "http") continue;
            const list = this.paths.get(ev.path) ?? [];
            list.push(ev);
            this.paths.set(ev.path, list);
        }
        for (const list of this.paths.values())
            list.sort((a, b) => a.t - b.t);
        this.duration = Math.max(1, fixture.meta.duration_ms);
    }

    async start () {
        if (this.server) return;
        const srv = http.createServer((req, res) => this.request(req, res));
        this.sockets.watch(srv);
        await new Promise<void>((resolve, reject) => {
            srv.once("error", reject);
            srv.listen(this.conn.port, () => resolve());
        });
        this.server = srv;
        this.started = Date.now();
    }

    /* The fixture path a request URL is for, or undefined. */
    path (url: string) {
        const base = this.conn.base_path ?? "";
        if (!url.startsWith(base)) return;
        const rest = url.slice(base.length);
        if (this.paths.has(rest)) return rest;
        let decoded;
        try { decoded = decodeURI(rest); } catch { return; }
        return this.paths.has(decoded) ? decoded : undefined;
    }

    authorised (req: http.IncomingMessage) {
        if (!this.conn.username) return true;
        const want = "Basic " + Buffer.from(
            `${this.conn.username}:${this.conn.password}`).toString("base64");
        return req.headers.authorization == want;
    }

    request (req: http.IncomingMessage, res: http.ServerResponse) {
        if (!this.authorised(req)) {
            this.refused++;
            res.writeHead(401, { "WWW-Authenticate": "Basic" }).end();
            return;
        }
        const url = req.url ?? "";
        if (req.method != "GET") {
            let body = "";
            req.on("data", c => body += c);
            req.on("end", () => {
                record_write(this.writes, url, body);
                res.writeHead(200, { "Content-Type": "application/json" })
                    .end("{}");
            });
            return;
        }

        const base = this.conn.base_path ?? "";
        const live = this.live && url.startsWith(base)
            ? this.live(url.slice(base.length)) : undefined;
        if (live) {
            this.delivered++;
            res.writeHead(live.status, { "Content-Type": live.content_type });
            res.end(live.body);
            return;
        }

        const path = this.path(url);
        if (path == undefined) {
            res.writeHead(404).end();
            return;
        }
        const now = this.frozen_at ?? this.now();
        const events = this.paths.get(path)!;
        let ev = events[0];
        for (const e of events) {
            if (e.t > now) break;
            ev = e;
        }
        this.delivered++;
        res.writeHead(ev.status, { "Content-Type": ev.content_type });
        res.end(this.bodies.get(path) ?? ev.body);
    }

    now () {
        return (Date.now() - this.started) % this.duration;
    }

    freeze (on: boolean) {
        this.frozen_at = on ? this.now() : undefined;
        if (!on) this.bodies.clear();
    }

    async set (address: string, value: any) {
        const path = this.path(address);
        if (path == undefined) throw new Error(`No path ${address}`);
        this.bodies.set(path, typeof value == "string" ? value : JSON.stringify(value));
    }

    drop (ms: number) {
        this.sockets.drop(ms);
    }

    async stop () {
        const srv = this.server;
        if (!srv) return;
        this.server = undefined;
        this.sockets.destroy();
        await new Promise<void>(r => srv.close(() => r()));
    }

    status (): MockStatus {
        return {
            id: this.conn.id, protocol: this.conn.protocol,
            name: this.conn.name, port: this.conn.port,
            running: !!this.server, delivered: this.delivered,
            clients: this.sockets.size, refused: this.refused,
            writes: this.writes, frozen: this.frozen_at != undefined,
            ...this.sockets.status(),
        };
    }
}
