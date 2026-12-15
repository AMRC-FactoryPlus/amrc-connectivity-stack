/*
 *  Factory+ / AMRC Connectivity Stack (ACS) Edge component
 *  Copyright 2023 AMRC
 */

import { EventEmitter } from "events";
import fs from "fs";
import timers from "timers/promises";

import type { Identity } from "@amrc-factoryplus/utilities";
import { ServiceClient } from "@amrc-factoryplus/utilities";

import { ConnState, DataGroup, Device, DeviceConnection, deviceOptions } from "./device.js";
import { devices_of, load_config, LoadedConfig } from "./edge-config.js";
import { DriverBroker } from "./driverBroker.js";
import { connection_hash, ScoutManager } from "./scout.js";
import { SparkplugNode } from "./sparkplugNode.js";
import { Clock, system_clock } from "./clock.js";
import * as UUIDs from "./uuids.js";

import { log } from "./helpers/log.js";
import { serialisationType, sparkplugConfig, } from "./helpers/typeHandler.js";

import { data_wait, DriverConnection } from "./devices/driver.js";
import { prune_snapshots } from "./derived.js";

/* The default for DRIVER_FILE_LIMIT. The agent holds a fetched file in
 * memory several times over while it encodes and sends it, so raising
 * this a long way also means raising the agent's memory limit. */
const DEFAULT_FILE_LIMIT = 10 * 1024 * 1024;

/* Connection types the Edge Agent used to run itself and no longer
 * does. A config naming one of these is from before the upgrade, so it
 * gets a message saying what happened rather than a generic one. */
export const RETIRED_CONN_TYPES = [
    "MTConnect", "S7", "EtherNet/IP", "Websocket",
];

/* Connection types the Edge Agent ran itself until ACS 7, each now
 * served by a split driver. Service-setup moves these connections to
 * their split drivers when ACS is upgraded, so a config still naming
 * one is a connection the move left alone. */
export const MOVED_CONN_TYPES = [
    "REST", "MQTT", "OPC UA", "UDP",
];

/* The error for a connection whose type the agent cannot run. It goes
 * to stderr, not through log(), which prints only with DEBUG set: the
 * devices on this connection publish nothing, and a site must be able
 * to see why. The other connections carry on. */
export function unknownConnTypeMessage (connection: any): string {
    const cType = connection?.connType;
    const name = connection?.name ?? "(unnamed)";
    const devices = (connection?.devices ?? [])
        .map((d: any) => d?.deviceId)
        .filter((d: any) => d != null);
    const devs = devices.length ? devices.join(", ") : "none";
    const why = MOVED_CONN_TYPES.includes(cType)
        ? `The Edge Agent no longer runs ${cType} connections itself: `
            + `since ACS 7 they run on the ${cType} split driver. `
            + `Service-setup moves them when ACS is upgraded, and left `
            + `this one alone. Its log says why. Fix that and upgrade `
            + `again, or edit the connection in the Manager and pick the `
            + `${cType} driver.`
        : RETIRED_CONN_TYPES.includes(cType)
        ? `The ${cType} connection type has been removed from the Edge `
            + `Agent. Move this connection to a split driver for ${cType}.`
        : `The Edge Agent does not know the connection type '${cType}'.`;
    return `ERROR: Connection '${name}' was not started and its devices `
        + `will publish no data (devices: ${devs}). ${why}`;
}

/* The name of the Node alert for a connection that was not started:
 * Alerts/Connection/<name> in the Edge Agent schema, whose names may
 * only hold letters, digits and underscores. */
export function connectionAlertName (connection: any): string {
    return String(connection?.name ?? "unnamed").replace(/[^A-Za-z0-9_]/g, "_")
        || "unnamed";
}

/* Does this parsed config contain a secret placeholder anywhere, in a
 * key or in a string value? Uses an explicit stack, as a config can be
 * tens of MB and deeply nested. The test is the "__FPSI__" prefix alone,
 * which is looser than the full token pattern in fetchConfig. A false
 * positive only costs the string round trip. A false negative would leak
 * a placeholder, and none is possible: JSON.stringify escapes none of
 * the characters in the prefix or the token, so any token in the
 * stringified config is also in a key or value here. */
export function hasSecretPlaceholder (root: unknown): boolean {
    const stack: unknown[] = [root];
    while (stack.length) {
        const node = stack.pop();
        if (typeof node === "string") {
            if (node.includes("__FPSI__")) return true;
        }
        else if (Array.isArray(node)) {
            for (const v of node) stack.push(v);
        }
        else if (node !== null && typeof node === "object") {
            for (const k of Object.keys(node)) {
                if (k.includes("__FPSI__")) return true;
                stack.push((node as any)[k]);
            }
        }
    }
    return false;
}

/**
 * Translator class basically turns config file into instantiated classes
 * for device protocol translation and Sparkplug communication
 */

export interface translatorConf {
    sparkplug: Partial<sparkplugConfig>,
    /* The config as fetched, with its secrets filled in, or null. */
    config?: any,
    /* What the agent runs, from the config in either form. */
    loaded: LoadedConfig,
}

/* How long a connection may take to report its first status after a
 * start or a reload before it counts as down. CONNECTION_START_TIMEOUT_MS
 * overrides it. See section 8.1 of
 * docs/design/2026-12-01-multiple-connections-design.md. */
const START_TIMEOUT = 30_000;

function start_timeout () {
    const ms = Number.parseInt(process.env.CONNECTION_START_TIMEOUT_MS ?? "", 10);
    return ms > 0 ? ms : START_TIMEOUT;
}

/* A connection the agent runs, with its state and the devices that
 * list it, in config order. */
interface ConnLink {
    key:        string,
    entry:      any,
    conn:       DeviceConnection,
    state:      ConnState,
    timer:      any,
    devices:    string[],
}

interface deviceInfo {
    connection: any;
    connectionDetails: any
}

export class Translator extends EventEmitter {
    /**
     * Class constructor - Unpacks config file and defines helpful class attributes
     * @param {Object} conf Config file from web UI
     */
    sparkplugNode!: SparkplugNode
    fplus: ServiceClient
    broker: DriverBroker
    pollInt: number

    /* The last connection set up of each type, for lookups. Several
     * connections can share a type (every split driver is "Driver"),
     * so stop() closes the full list below, not these. */
    connections: {
        [index: string]: any
    }
    /* Every connection set up, so stop() closes each one. */
    allConnections: DeviceConnection[] = []
    devices: {
        [index: string]: any
    }
    /* Bumped whenever this.devices is rebuilt, so the data routes of
     * each connection know to rebuild too. */
    deviceGen = 0
    /* Paths of secret files that a placeholder in the config named but
     * that did not exist when fetchConfig ran. See waitForSecrets. */
    missingSecrets: string[] = []
    /* Aborted by stop(), to cancel waitForSecrets. */
    abort = new AbortController()
    /* The largest file a driver may have fetched from the Files
     * service, in bytes. */
    fileLimit: number
    /* Runs Edge Scout scans. Made once the agent knows its UUID. */
    scout?: ScoutManager
    /* The config_hash of each connection, by connection UUID, from
     * the config as stored, before secrets are filled in. */
    configHashes: Map<string, string> = new Map()
    /* The clock handed to the node, the connections and the devices. */
    clock: Clock
    /* Each connection run, by key (its UUID), with its state. */
    links: Map<string, ConnLink> = new Map()
    /* How long a connection may stay starting, in ms. */
    startTimeout = start_timeout()

    constructor(fplus: ServiceClient, pollInt: number, broker: DriverBroker,
        clock: Clock = system_clock)
    {
        super();

        this.fplus = fplus;
        this.clock = clock;
        this.broker = broker;
        this.pollInt = pollInt;
        this.connections = {};
        this.devices = {};
        this.fileLimit = parseInt(process.env.DRIVER_FILE_LIMIT ?? "")
            || DEFAULT_FILE_LIMIT;
    }

    /* Serve driver req/<what> messages. Drivers have no Factory+
     * identity of their own, so the agent makes specific, known reads
     * on their behalf, each by UUID:
     *
     *  cassette    an edge-sim cassette (the Cassette application)
     *  file        a file from the Files service, for edge-ftp
     */
    async driverRequest({ id, msg, data, payload }) {
        if (msg != "req") return;

        const reply = (body: object) => this.broker.publish({
            id, msg: "rsp", data,
            payload: Buffer.from(JSON.stringify(body)),
        }).catch(e => log(`Driver rsp publish failed: ${e}`));

        if (data == "file")
            return this.fileRequest(id, payload, reply);
        if (data != "cassette")
            return reply({ error: `Unknown request: ${data}` });

        const uuid = payload.toString().trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid))
            return reply({ uuid, error: "Not a cassette UUID" });

        try {
            const doc = await this.fplus.ConfigDB.get_config(
                UUIDs.App.Cassette, uuid);
            if (!doc)
                return reply({ uuid, error: "Cassette not found in ConfigDB" });
            log(`Fetched cassette ${uuid} for driver ${id}`);
            return reply({ uuid, cassette: doc });
        }
        catch (e: any) {
            log(`Cassette fetch ${uuid} for driver ${id} failed: ${e.message}`);
            return reply({ uuid, error: `ConfigDB fetch failed: ${e.message}` });
        }
    }

    /* Fetch a file from the Files service for a driver to write to its
     * device. Which files the agent may fetch is up to its own Download
     * grant. The whole file is held in memory and sent base64-encoded,
     * so files over fileLimit are refused. */
    async fileRequest(id: string, payload: Buffer, reply: (body: object) => Promise<void>) {
        const uuid = payload.toString().trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid))
            return reply({ uuid, error: "Not a file UUID" });

        const limit = this.fileLimit;
        const fail = (error: string) => {
            log(`File fetch ${uuid} for driver ${id} failed: ${error}`);
            return reply({ uuid, error });
        };

        try {
            const res = await this.fplus.Fetch.fetch({
                service:    UUIDs.Service.Files,
                url:        `/v1/file/${uuid}`,
                headers:    { Accept: "application/octet-stream" },
                /* The HTTP cache would keep a copy of every file. */
                cache:      "no-store",
            });
            switch (res.status) {
            case 200:
                break;
            case 0:
                return fail("Can't reach the Files service");
            case 403:
                return fail("This Edge Agent may not download that file. "
                    + "Edge Agents can only fetch files in the Edge delivery file class.");
            case 404:
                return fail("File not found");
            default:
                return fail(`Files service returned ${res.status}`);
            }

            const length = Number(res.headers.get("content-length"));
            if (length > limit)
                return fail(`File is ${length} bytes, over the ${limit} byte limit`);

            /* Count as it arrives, in case there was no length. */
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of res.body) {
                size += chunk.length;
                if (size > limit)
                    return fail(`File is over the ${limit} byte limit`);
                chunks.push(chunk);
            }

            log(`Fetched file ${uuid} (${size} bytes) for driver ${id}`);
            return reply({ uuid, size,
                content: Buffer.concat(chunks).toString("base64") });
        }
        catch (e: any) {
            return fail(`Files service fetch failed: ${e.message}`);
        }
    }

    /**
     * Start function instantiates all connections defined in the config file
     */
    async start() {
        try {
            // Fetch our config
            const ids = await this.fetchIdentities();
            const conf = await this.fetchConfig(ids.uuid!);
            /* A connection the agent cannot run raises an alert on the
             * Node, so it shows without anyone reading the log. */
            const notStarted = conf.loaded.connections
                .map(c => c.entry)
                .filter(c => !this.chooseDeviceInfo(c?.connType))
                .map(c => connectionAlertName(c));
            const spConf = {
                ...conf.sparkplug!, address: ids.sparkplug!, uuid: ids.uuid!,
                alerts: {
                    ...conf.sparkplug!.alerts!,
                    connections: [...new Set(notStarted)],
                },
            };

            // Create sparkplug node
            this.sparkplugNode = await new SparkplugNode(this.fplus, spConf, this.clock).init();
            log(`Created Sparkplug node "${ids.sparkplug!}".`);

            /* Scanning is an extra. If it can't start, the devices
             * still run. */
            try {
                this.scout = new ScoutManager({
                    fplus:  this.fplus,
                    broker: this.broker,
                    node:   ids.uuid!,
                });
            }
            catch (e) {
                console.error(`Edge Scout is not available: ${(e as Error).message}`);
            }

            log("Starting driver broker...");
            //this.broker.on("message", msg => 
            //    log(util.format("Driver message: %O", msg)));
            this.broker.on("message", m => this.driverRequest(m));
            await this.broker.start();

            // Create every connection, then every device
            log('Building up connections and devices...');
            this.runConfig(conf.loaded);

            // Setup Sparkplug node handlers
            this.setupSparkplug();

            /* Record any scan that was running when the agent last
             * stopped as interrupted. */
            await this.scout?.init();

            if (this.missingSecrets.length)
                this.waitForSecrets(this.missingSecrets)
                    .catch(e => log(`Error waiting for secrets: ${e}`));

        } catch (e: any) {
            log(`Error starting translator: ${e.message}`);
            console.error((e as Error).stack);

            // If the config is giving us errors we'll stop here
            log(`Error starting translator.`);
            await this.stop();
        }
    }

    /**
     * Stop function stops all devices, connections, and clients in preparation for destruction
     */
    async stop(kill: Boolean = false) {
        this.abort.abort();
        /* Cancel running scans and finish their status writes while
         * the broker can still reach the drivers. */
        log('Waiting for scans to stop...');
        await this.scout?.stop()
            .catch(e => console.error(`Stopping scans failed: ${e}`));
        log('Waiting for devices to stop...');
        await Promise.all(Object.values(this.devices)?.map((dev: Device) => {
            log(`Stopping device ${dev._name}`);
            dev.stop();
        }));
        for (const link of this.links.values())
            this.clock.clear_timeout(link.timer);
        this.links.clear();
        log('Waiting for connections to close...');
        await Promise.all(this.allConnections.splice(0).map((connection) => {
            log(`Closing connection ${connection._type}`);
            connection.close();
        }));
        log("Stopping driver broker...");
        await this.broker.stop();
        log('Waiting for sparkplug node to stop...');
        await this.sparkplugNode?.stop();

        log('Stop complete.');

        this.emit('stopped', kill);
    }

    setupSparkplug() {
        const sp = this.sparkplugNode;

        /**
         * What to do when a Sparkplug Birth certificate is requested
         * @param deviceId The Device ID which must produce a birth certificate
         */
        sp.on('dbirth', (deviceId) => {
            log('Handling DBIRTH request for ' + deviceId);
            Object.values(this.devices).find((e: Device) => e._name === deviceId)?._publishDBirth();
        });

        /**
         * What to do when a Sparkplug Birth certificate is requested
         * @param deviceId The Device ID which must produce a birth certificate
         */
        sp.on('dbirth-all', () => {
            log('Publishing DBIRTH request for all devices');
            Object.values(this.devices)?.map((dev: Device) => {
                dev._publishDBirth();
            })
        });

        /**
         * What to do when a Sparkplug Device Command is received
         * @param deviceId The Device ID which must produce a birth certificate
         * @param payload The Sparkplug payload containing DCMD metrics
         */
        sp.on('dcmd', (deviceId, payload) => {
            log('Handling DCMD request for ' + deviceId);
            Object.values(this.devices).find((e: Device) => e._name === deviceId)?._handleDCmd(payload);
        });

        /* Node Control/Scout, already parsed from JSON. */
        sp.on('scout', (req) => this.scout?.request(req));

        // Listen to the stop event
        sp.on('stop', () => {
            log('Handling stop request for all devices');
            this.stop();
        })
    }

    /* Run a loaded config: every connection first, keyed by UUID, then
     * every device, each given its connections. Then the connections
     * open. */
    runConfig (loaded: LoadedConfig) {
        const made = new Map<string, { entry: any, conn: DeviceConnection }>();
        for (const { key, entry } of loaded.connections) {
            const readers = devices_of(loaded, key);
            const conn = this.makeConnection(entry, readers);
            if (!conn) continue;
            made.set(key, { entry, conn });
            this.checkPayloadFormat(entry, readers);
        }

        const listing = new Map<string, string[]>();
        for (const d of loaded.devices) {
            const sources = d.connections
                .filter(k => made.has(k))
                .map(k => {
                    const { entry, conn } = made.get(k)!;
                    return {
                        key:            k,
                        conn,
                        pollInt:        entry.pollInt,
                        payloadFormat:  entry.payloadFormat,
                        delimiter:      entry.delimiter,
                        uuid:           typeof entry.uuid == "string" ? entry.uuid : undefined,
                        driverId:       entry.driverId ?? entry.name,
                        polled:         entry.polled === true,
                        name:           typeof entry.name == "string" ? entry.name : k,
                        preferredTimeout: entry.preferredTimeout,
                    };
                });
            if (!sources.length) continue;
            try {
                this.devices[d.deviceId] = new Device(this.sparkplugNode, null, {
                    ...d,
                    sources,
                    gather: data_wait(),
                }, this.clock);
            }
            catch (err) {
                log(`Error when trying to create device ${d.deviceId}: ${(err as Error).message}`);
                continue;
            }
            for (const s of sources)
                listing.set(s.key, [...listing.get(s.key) ?? [], d.deviceId]);
        }
        this.deviceGen++;
        /* The derived metrics snapshots no device took back are dropped
         * once a valid config has built its devices. A start with no
         * config, as before a late secret, keeps them (section 11 of
         * the derived metrics design). */
        if (loaded.valid) prune_snapshots();

        for (const [key, { entry, conn }] of made)
            this.linkConnection(key, entry, conn, listing.get(key) ?? []);
        for (const { entry, conn } of made.values()) {
            log(`Opening connection ${entry.name ?? ""}`);
            conn.open();
        }
    }

    /* Make the connection object for an entry, or log why it can't
     * run and return undefined. */
    makeConnection (connection: any, devices: string[]): DeviceConnection | undefined {
        const cType = connection.connType;
        const deviceInfo = this.chooseDeviceInfo(cType);

        if (deviceInfo == undefined) {
            console.error(unknownConnTypeMessage({
                ...connection,
                devices: devices.map(deviceId => ({ deviceId })),
            }));
            return;
        }

        // Instantiate device connection
        const newConn: DeviceConnection = this.connections[cType] = new deviceInfo.connection(
            connection.connType,
            connection[deviceInfo.connectionDetails],
            /* XXX These additional parameters are a hack for now to
             * make the DriverConnection work. They want refactoring
             * later. A split driver's id is its name unless the config
             * gives it a driverId, because the name can't be an id. */
            connection.driverId ?? connection.name,
            this.broker,
            this.clock);

        this.allConnections.push(newConn);

        /* Every split driver can be asked to scan, under its
         * connection's UUID. */
        if (this.scout && newConn instanceof DriverConnection
            && typeof connection.uuid == "string")
            this.scout.add_connection(connection.uuid, newConn, {
                config_hash: this.configHashes.get(connection.uuid) ?? null,
            });

        return newConn;
    }

    /* Set up one form 1 connection entry, with its devices nested in
     * it, as the agent did before form 2. Kept for the tests that build
     * a connection this way. */
    async setupConnection(connection: any): Promise<void> {
        const devices = (connection.devices ?? []).map((d: any) => d?.deviceId);
        const newConn = this.makeConnection(connection, devices);
        if (!newConn) return;
        this.checkPayloadFormat(connection, devices);
        this.runDevices(connection, newConn);
    }

    /* Warn about a configuration that cannot ever produce data.
     *
     * An external driver publishes a payload for the Edge Agent to decode, so
     * its connection must name a format. "Defined by Protocol" means the
     * opposite: the connection has already decoded the value itself, which
     * was true of the built-in connections and is never true of a driver. Left on that
     * setting the payload arrives, finds no parser, and is dropped, leaving
     * every metric read through it empty with nothing logged.
     *
     * Checked here rather than per read, so it is said once at startup where
     * someone will see it. */
    checkPayloadFormat (connection: any, devices: string[]) {
        if (connection.connType !== "Driver") return;
        if (connection.payloadFormat !== serialisationType.ignored) return;

        for (const device of devices)
            log(`Device ${device} on driver connection `
                + `${connection.name} has payload format `
                + `"${serialisationType.ignored}". An external driver sends a `
                + `payload for the Edge Agent to decode, so this device will `
                + `produce no data. Set the connection's payload format to the `
                + `format the driver publishes, usually JSON.`);
    }

    /* Run the devices nested in a form 1 connection entry on one
     * connection, as the agent did before form 2. Each device reads
     * through that connection only. */
    runDevices(connection: any, newConn: DeviceConnection, ){
        log(`Edge-Agent to be run in Default Mode for ${connection.name}`);
        const key = typeof connection.uuid == "string" ? connection.uuid
            : String(connection.name ?? "");

        try{
            const ids: string[] = [];
            connection.devices?.forEach((devConf: deviceOptions) => {
                this.devices[devConf.deviceId] = new Device(
                    this.sparkplugNode, newConn,
                    { ...devConf, connection: key }, this.clock);
                ids.push(devConf.deviceId);
            });
            this.deviceGen++;
            this.linkConnection(key, connection, newConn, ids);
            // Open the connection
            newConn.open();
        }
        catch(err){
            log(`Error when trying to create devices ${(err as Error).message}`)
        }
    }

    /* Follow a connection's state and hand its data to the devices
     * that read through it. */
    linkConnection (key: string, entry: any, conn: DeviceConnection, devices: string[]) {
        const link: ConnLink = { key, entry, conn, state: "starting", timer: null, devices };
        this.links.set(key, link);

        /* A connection that has not reported in time is down. */
        link.timer = this.clock.set_timeout(() => {
            link.timer = null;
            if (link.state == "starting")
                log(`Connection ${entry.name ?? key} has not reported a `
                    + `status in ${this.startTimeout} ms, so it is down`);
            this.setState(link, "down");
        }, this.startTimeout);
        /* A test that never stops the agent must still be able to
         * exit. The agent always has other handles. */
        link.timer?.unref?.();

        /* A driver's status. UP is up and anything else is down, except
         * that READY while starting is part of a normal start: the
         * driver is waiting for the conf the agent sends next. */
        conn.on("status", (status: string) => {
            /* The preferred sources look at the status itself. */
            for (const id of link.devices)
                this.devices[id]?._driverStatus?.(key, status);
            if (status == "UP") this.setState(link, "up");
            else if (!(link.state == "starting" && status == "READY"))
                this.setState(link, "down");
        });
        /* A connection with no statuses says open and close. */
        conn.on("open", () => this.setState(link, "up"));
        conn.on("close", () => this.setState(link, "down"));

        // What to do when the device connection has new data from a device.
        // Only the devices that own one of the addresses on this
        // connection can use it, so call just those, in config order, with
        // the whole message. Splitting the message per address would change
        // what _handleData sees (it checks the number of keys). A split
        // driver's connection gathers messages that arrive together and
        // passes a DataGroup, which _handleData reads per address.
        let routes: Map<string, number[]> = new Map();
        let routeGen = -1;
        conn.on("data", (obj: { [index: string]: any }, parseVals = true, group?: DataGroup) => {
            if (routeGen !== this.deviceGen) {
                routes = this.buildRoutes(link.devices, key);
                routeGen = this.deviceGen;
            }
            // Not a Set of one: avoid allocating on the common path
            let owners: number[] | undefined;
            let union: Set<number> | undefined;
            for (const addr in obj) {
                const own = routes.get(addr);
                if (!own) continue;
                if (!owners) owners = own;
                else {
                    union ??= new Set(owners);
                    for (const i of own) union.add(i);
                }
            }
            if (union) owners = [...union].sort((a, b) => a - b);
            if (!owners) return;
            /* One device failing must not stop the others. Device
             * catches a payload it can't read; this catches the
             * rest, which on a split driver would otherwise be
             * uncaught and end the process. */
            for (const i of owners) {
                const id = link.devices[i];
                try {
                    this.devices[id]?._handleData(obj, parseVals, group, key);
                }
                catch (e) {
                    console.error(`Device ${id} failed to handle data: ${(e as Error)?.message ?? e}`);
                }
            }
        });
    }

    /* A connection's new state, told to every device that lists it. */
    setState (link: ConnLink, state: ConnState) {
        if (link.state == state) return;
        if (link.timer) {
            this.clock.clear_timeout(link.timer);
            link.timer = null;
        }
        link.state = state;
        for (const id of link.devices)
            this.devices[id]?._connectionState(link.key, state);
    }

    /* Map each address read through a connection to the indices (into
     * ids) of the devices that read it, in ascending order. Addresses
     * come from the devices as currently registered in this.devices.
     * UDP data uses the address "". */
    buildRoutes (ids: (string | deviceOptions)[], key?: string): Map<string, number[]> {
        const routes = new Map<string, number[]>();
        ids.forEach((d, i) => {
            const id = typeof d == "string" ? d : d.deviceId;
            const device = this.devices[id];
            /* A device's preferred addresses on the connection too. */
            const addrs: string[] = (key === undefined
                ? device?._metrics?.addresses
                : device?.addressesOn?.(key) ?? device?._metrics?.addressesOn(key)) ?? [];
            for (const addr of addrs) {
                const own = routes.get(addr);
                if (own) own.push(i);
                else routes.set(addr, [i]);
            }
        });
        return routes;
    }

    /* Every connection is a split driver now. Anything else is a
     * connection type this agent cannot run. */
    chooseDeviceInfo(connType: string): deviceInfo | undefined {
        if (connType == "Driver")
            return {
                connection: DriverConnection,
                connectionDetails: "DriverDetails",
            };
        return;
    }

    /* Fetch our identities (UUID, Sparkplug) from the Auth service. */
    async fetchIdentities(): Promise<Identity> {
        const auth = this.fplus.Auth;

        const ids = await this.retry("identities", async () => {
            const ids = await auth.find_principal();
            if (!ids || !ids.uuid || !ids.sparkplug) throw "Auth service not responding correctly";
            return ids;
        });

        log(`Found my identities: UUID ${ids.uuid}, Sparkplug ${ids.sparkplug}`);
        return ids;
    }

    /* Fetch our config from the ConfigDB. */
    async fetchConfig(uuid: string): Promise<translatorConf> {
        const cdb = this.fplus.ConfigDB;

        /* XXX This is a mess. We want an Error monad, I think, or
         * recast everything with try/catch/custom exceptions */

        let [config, etag] = await this.retry("config", () => cdb.get_config_with_etag(UUIDs.App.AgentConfig, uuid));

        log(`Fetched config with etag [${etag}]`);

        /* Hash each connection before secrets are filled in. */
        const entries = config?.version >= 2 ? config?.connections : config?.deviceConnections;
        this.configHashes = new Map((Array.isArray(entries) ? entries : [])
            .filter((c: any) => typeof c?.uuid == "string")
            .map((c: any) => [c.uuid, connection_hash(c)]));

        let valid = true;
        /* Skip the string round trip when there is nothing to fill. For
         * a large config it costs a transient of over 100 MiB. */
        if (config && hasSecretPlaceholder(config)) {
            // Replace all occurrences of __FPSI_<v4UUID> with the actual
            // secret of the same name from /etc/secrets

            // First, convert it to a string
            const configString = JSON.stringify(config);

            // Then, replace all occurrences of __FPSI_<v4UUID> with the
            // actual secret of the same name from the secret path

            // If the SECRETS_PATH is set in the environment, use that as the secret path, otherwise use the default
            const secretBasePath = process.env.SECRETS_PATH || '/etc/secrets';

            /* Two token shapes exist in the field, and both must resolve.
             *
             * The Manager mints these with crypto.randomUUID(), giving 36
             * characters with hyphens. That API only exists in a secure
             * context, so a Manager served over plain HTTP falls back to 32
             * hex characters with none. This pattern only accepted the first,
             * so on an HTTP deployment every secret passed through
             * unsubstituted and the driver received the literal placeholder,
             * which it then sent to the remote service as the credential.
             *
             * The failure was silent from here: nothing matched, so nothing
             * was reported missing, and the error surfaced as an
             * authentication rejection from a third party.
             *
             * The alternation is deliberate rather than a {32,36} range. A
             * range is greedy and, next to a hyphenated token, could consume
             * part of a neighbouring value. */
            const FPSI = /__FPSI__(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|[a-f0-9]{32})/g;

            const missing = new Set<string>();
            const secretReplacedConfig = configString.replace(FPSI, (match) => {
                // Attempt to get the secret contents from the file in /etc/secrets with the same name
                const secretPath = `${secretBasePath}/${match}`;
                try {
                    const val = fs.readFileSync(secretPath, 'utf8');
                    return val;
                } catch (err: any) {
                    // Handle error (e.g., file not found) gracefully
                    console.error(`Error reading secret from ${match}: ${err.message}`);
                    /* The secret may simply not have arrived yet. The
                     * Manager commits it to the cluster's git repo as a
                     * SealedSecret, and Flux applies that on its own
                     * interval, so a new agent can start first. */
                    if (err.code === "ENOENT") missing.add(secretPath);
                    valid = false;
                    return "SECRET_NOT_FOUND";
                }
            });

            // Then, convert it back to an object and validate
            if (valid) {
                try {
                    config = JSON.parse(secretReplacedConfig);
                    //valid = validateConfig(config);
                } catch {
                    valid = false;
                }
            }
            this.missingSecrets = [...missing];
        }

        const loaded = load_config(config && valid ? config : null);

        if (!valid) log("Config is invalid or nonexistent, ignoring");

        return {
            sparkplug: {
                nodeControl: config?.sparkplug,
                configRevision: etag,
                alerts: {
                    configFetchFailed: !config,
                    configInvalid: !valid,
                },
            },
            config: valid ? config : null,
            loaded,
        };
    }

    /* Wait for missing secret files to appear, then restart in-process
     * to load the config again, as a config reload does. Kubernetes
     * updates a mounted secret volume in place, but nothing else would
     * tell us, and without this the agent ran with no devices until its
     * pod was restarted.
     *
     * This polls rather than using fs.watch. Kubernetes swaps a whole
     * new directory in behind the "..data" symlink, which a watch on
     * the file misses. existsSync follows the per-file symlink, so it
     * sees the new file as soon as the swap is done. The interval backs
     * off to a cap, as the wait is usually minutes (the Flux interval
     * plus the kubelet sync period) but can be indefinite. */
    async waitForSecrets(paths: string[]) {
        const signal = this.abort.signal;
        const maxDelay = 30;
        let delay = 1;

        while (true) {
            if (signal.aborted) return;
            const still = paths.filter(p => !fs.existsSync(p));
            if (!still.length) break;

            /* The paths name the placeholder, never the value. */
            log(`Waiting for ${still.length} secret(s) to be mounted: `
                + `${still.join(", ")}. Checking again in ${delay}s...`);
            try {
                await timers.setTimeout(delay * 1000, undefined, { signal });
            }
            catch (e: any) {
                /* stop() was called; the next start does its own check. */
                if (e?.name === "AbortError") return;
                throw e;
            }
            delay = Math.min(delay * 2, maxDelay);
        }

        log("All missing secrets are now present. Reloading config...");
        this.stop();
    }

    async retry<RV>(what: string, fetch: () => Promise<RV>): Promise<RV> {
        const interval = this.pollInt;

        while (true) {
            log(`Attempting to fetch ${what}...`);
            try {
                const rv = await fetch();
                log(`Fetched ${what}.`);
                return rv;
            } catch (e) {
                log(`Failed to fetch ${what}: ${e}.\n
Trying again in ${interval} seconds...`);
            }
            await timers.setTimeout(interval * 1000);
        }
    }
}
