/*
 * ACS Edge Agent
 * Fakes of the driver broker and the Sparkplug client, shared by the tests
 * Copyright 2026 University of Sheffield
 */

import { EventEmitter } from "events";

import { DriverBroker } from "../../lib/driverBroker";

/* A message between the agent and a driver, as the broker carries it. */
export interface DriverMessage {
    id:         string,
    msg:        string,
    data?:      string,
    payload:    Buffer,
}

/* The driver broker, without MQTT. What the agent publishes to drivers
 * is kept in sent. What a driver publishes is played to every
 * "message" listener with send(). Drivers that confirm writes are in
 * confirming, and drivers that take scout messages in subscribed. */
export class FakeBroker extends EventEmitter {
    /* The driver id send() and status() use when given none. */
    id: string
    sent: DriverMessage[] = []
    confirming = new Set<string>()
    subscribed = new Set<string>()
    started = 0
    stopped = 0

    constructor (opts: { id?: string, confirms?: boolean } = {}) {
        super();
        this.id = opts.id ?? "drv";
        if (opts.confirms) this.confirming.add(this.id);
    }

    /* The broker as the agent's code takes it. */
    get as_broker () { return this as unknown as DriverBroker; }

    async start () { this.started++; }
    async stop () { this.stopped++; }

    async publish (p: DriverMessage) { this.sent.push(p); }

    confirms_writes (id: string) { return this.confirming.has(id); }
    scouts (id: string) { return this.subscribed.has(id); }

    /* A driver subscribes to, or leaves, its scout topic. */
    subscribe (id = this.id) {
        this.subscribed.add(id);
        this.emit("scout", id, true);
    }
    unsubscribe (id = this.id) {
        this.subscribed.delete(id);
        this.emit("scout", id, false);
    }

    /* A driver publishes a message to the agent. */
    send (msg: string, data: string | undefined, payload: Buffer | string, id = this.id) {
        this.emit("message", { id, msg, data, payload: Buffer.from(payload) });
    }
    /* A driver reports its status. */
    status (status: string, id = this.id) {
        this.send("status", undefined, status, id);
    }

    /* What the agent sent, of one kind. */
    of (msg: string, id?: string) {
        return this.sent.filter(p => p.msg == msg && (id === undefined || p.id == id));
    }
    polls (id?: string) { return this.of("poll", id); }
    /* The typed writes sent, as parsed JSON with the address. */
    writes (id?: string) {
        return this.of("write", id).map(w => ({
            addr: w.data, ...JSON.parse(w.payload.toString()),
        }));
    }
    /* The scout messages sent to one driver, parsed. */
    scout (id = this.id): any[] {
        return this.of("scout", id).map(p => JSON.parse(p.payload.toString()));
    }
}

/* The Sparkplug client a SparkplugNode gets from fplus. It records
 * each call, and a test plays the client's events (connect, birth,
 * dcmd and so on) with emit(). */
export class FakeSparkplugClient extends EventEmitter {
    calls: [string, ...any[]][] = []
    stopped = 0

    connect () { this.calls.push(["connect"]); }
    stop () { this.stopped++; this.calls.push(["stop"]); }
    publishNodeBirth (p: any, o?: any) { this.calls.push(["NBIRTH", p, o]); }
    publishNodeData (p: any, o?: any) { this.calls.push(["NDATA", p, o]); }
    publishDeviceBirth (d: string, p: any, o?: any) { this.calls.push(["DBIRTH", d, p, o]); }
    publishDeviceData (d: string, p: any, o?: any) { this.calls.push(["DDATA", d, p, o]); }
    publishDeviceDeath (d: string, p: any) { this.calls.push(["DDEATH", d, p]); }

    /* The calls of one kind, each as [kind, ...arguments]. */
    of (kind: string) { return this.calls.filter(c => c[0] == kind); }
    /* The payloads of one kind of publish. */
    payloads (kind: string) {
        return this.of(kind).map(c => c[0].startsWith("N") ? c[1] : c[2]);
    }
}

/* An fplus that hands out one Sparkplug client, and keeps the options
 * each request for it gave. */
export function fake_fplus (client: FakeSparkplugClient, extra: any = {}) {
    const opts: any[] = [];
    const fplus: any = {
        ...extra,
        MQTT: {
            basic_sparkplug_node: async (o: any) => { opts.push(o); return client; },
        },
    };
    return { fplus, opts };
}
