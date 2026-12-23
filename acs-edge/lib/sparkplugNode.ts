/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import {EventEmitter} from "events";
import {v5 as uuidv5} from "uuid";
import Long from "long";

import {ServiceClient} from "@amrc-factoryplus/utilities";

import {log, logf} from "./helpers/log.js";
import {metricIndex, Metrics, sparkplugConfig, sparkplugDataType, sparkplugMetric, sparkplugPayload,} from "./helpers/typeHandler.js";
import * as UUIDs from "./uuids.js";
import { Clock, system_clock } from "./clock.js";
import { CONFIG_FORM } from "./edge-config.js";
import { ENGINE_VERSION } from "@amrc-factoryplus/derived-metrics";

/* Timestamps below this value are treated as milliseconds and converted
 * to nanoseconds. Mirrors the same threshold in js-service-client. */
const NS_THRESHOLD = 1_000_000_000_000_000n;
const MS_TO_NS     = 1_000_000n;

/* Normalise a ms or ns number/bigint to nanoseconds as a BigInt. */
function normalizeToNanos(ts: number | bigint): bigint {
    const n = BigInt(ts);
    return n < NS_THRESHOLD ? n * MS_TO_NS : n;
}

/* Convert a nanosecond BigInt to an unsigned Long for the Sparkplug
 * protobuf encoder, which uses Long for uint64 fields. */
function ns_to_long(ns: bigint): Long {
    return Long.fromString(ns.toString(), true);
}

class InstanceBuilder {
    #uuid: string

    constructor(uuid: string) {
        this.#uuid = uuid;
    }

    fp_v5_uuid(...args: string[]) {
        return uuidv5(args.join(":"), UUIDs.Special.FactoryPlus);
    }

    mk_instance(schema: string, prefix: string) {
        const instance = this.fp_v5_uuid(UUIDs.Special.V5Metric,
            this.#uuid, prefix);
        return [
            {
                name: `${prefix}/Schema_UUID`,
                type: sparkplugDataType.uuid,
                value: schema,
            },
            {
                name: `${prefix}/Instance_UUID`,
                type: sparkplugDataType.uuid,
                value: instance,
            },
        ];
    }

    build_alert(typ: string, name: string, value: boolean) {
        const prefix = `Alerts/${name}`;

        return [
            ...this.mk_instance(UUIDs.Schema.Alert, prefix),
            {
                name: `${prefix}/Type`,
                type: sparkplugDataType.uuid,
                value: typ,
            },
            {
                name: `${prefix}/Active`,
                type: sparkplugDataType.boolean,
                value: value,
            },
        ];
    }
}

export class SparkplugNode extends (
    EventEmitter
) {
    #fplus: ServiceClient
    #conf: sparkplugConfig
    #client: any
    #metrics: Metrics
    isOnline: boolean
    #aliasCounter: number
    #metricNameIndex: metricIndex
    /* The clock the node stamps its own messages with. */
    #clock: Clock

    constructor(fplus: ServiceClient, conf: sparkplugConfig, clock: Clock = system_clock) {
        super();
        this.#fplus = fplus;
        this.#conf = conf;
        this.#clock = clock;

        /* XXX This is about to be overwritten by .init(). But TS
         * insists we initialise here. Making it nullable just causes
         * mess everywhere. */
        this.#metrics = new Metrics([], clock);
        this.#metricNameIndex = {};
        this.#aliasCounter = 0; // Counter to keep track of metrics aliases for this Edge Node

        this.isOnline = false; // Whether client is online or not
    }

    async init() {
        // Generate randomized client ID
        const address = this.#conf.address;
        const clientId = address.group + '-' + address.node + '-'
            + (Math.random() * 1e17).toString(36);

        // conf.keepalive = 10;
        this.#client = await this.#fplus.MQTT.basic_sparkplug_node({
            address,
            clientId,
            publishDeath: true,
        });

        this.#client.connect();

        // What to do when the client connects
        this.#client.on("connect", () => this.onConnect());
        // What to do once the client has connected and should publish an NBIRTH certificate
        this.#client.on("birth", () => this.#publishNBirth());


        // What to do when a DCMD message is received
        this.#client.on("dcmd", (deviceId: string, payload: sparkplugPayload) => {
                this.emit("dcmd", deviceId, payload);
            }
        );
        // What to do when an NCMD message is received
        this.#client.on("ncmd", (payload: sparkplugPayload) => {
            this.#handleNCmd(payload);
        });

        // What to do when the client is trying to reconnect
        this.#client.on("reconnect", () => this.onReconnect());
        // What to do when the client goes offline
        this.#client.on("offline", () => this.onOffline());
        // What to do when the client receives an error
        this.#client.on("error", (err: Error) => this.onError(err));
        // What to do when the client connection is closed
        this.#client.on("close", () => this.onClose());
        // Default Edge Node metrics
        const builder = new InstanceBuilder(this.#conf.uuid);
        this.#metrics = new Metrics([
            {
                name: "Schema_UUID",
                type: sparkplugDataType.uuid,
                value: UUIDs.Schema.EdgeAgent,
            },
            {
                name: "Instance_UUID",
                type: sparkplugDataType.uuid,
                value: this.#conf.uuid,
            },
            {
                name: "Config_Revision",
                type: sparkplugDataType.uuid,
                value: this.#conf.configRevision ?? UUIDs.Special.Null,
            },
            {
                /* The newest Edge Agent config form this agent reads.
                 * The Admin UI refuses to write form 2 for an agent
                 * that does not publish this. */
                name: "Config_Format",
                type: sparkplugDataType.uInt16,
                value: CONFIG_FORM,
            },
            {
                /* The version of the derived metrics rule engine. The
                 * Admin UI warns when a rule is saved for a node whose
                 * agent does not publish this. */
                name: "Derived_Metrics",
                type: sparkplugDataType.uInt16,
                value: ENGINE_VERSION,
            },
            {
                /* This agent runs preferred sources. The Admin UI warns
                 * when one is saved for a node whose agent does not
                 * publish this. */
                name: "Preferred_Sources",
                type: sparkplugDataType.uInt16,
                value: 1,
            },
            {
                name: "Node Properties/Type",
                type: sparkplugDataType.string,
                value: "ACS Edge Agent"
            },
            {
                name: "Node Control/Rebirth", // Rebirth command
                type: sparkplugDataType.boolean,
                value: false,
            },
            {
                // Command to reload the node configuration from the Management App
                name: "Node Control/Reload Edge Agent Config",
                type: sparkplugDataType.boolean,
                value: false
            },
            {
                // Whether payload should be compressed or not
                name: "Node Control/Payload Compression",
                type: sparkplugDataType.boolean,
                value: this.#conf.nodeControl?.compressPayload ?? false,
            },
            {
                /* Edge Scout: start or cancel a scan of a connection's
                 * addresses. The command is a JSON string; see
                 * lib/scout.ts. The Admin UI looks for this metric to
                 * tell whether this agent can scan. */
                name: "Node Control/Scout",
                type: sparkplugDataType.string,
                value: "",
            },
            ...builder.build_alert(
                UUIDs.Alert.ConfigFetchFailed, "Config_Unavailable",
                this.#conf.alerts?.configFetchFailed ?? false),
            ...builder.build_alert(
                UUIDs.Alert.ConfigInvalid, "Config_Invalid",
                this.#conf.alerts?.configInvalid ?? false),
            /* Each connection the agent could not start. */
            ...(this.#conf.alerts?.connections ?? []).flatMap(name =>
                builder.build_alert(UUIDs.Alert.Connection,
                    `Connection/${name}`, true)),
        ], this.#clock);

        return this;
    }

    /**
     * Rehash metric to be in Sparkplug format. Metric is prepared without name or
     * properties for NDATA/DDATA to save space
     * @param {sparkplugMetric[]} metrics Array of metrics to be published
     * @param {boolean} birth Whether we are preparing a birth certificate or data
     */
    async #preparePayload(metrics: sparkplugMetric[], birth: boolean = false): Promise<sparkplugPayload> {
        const newMetrics: sparkplugMetric[] = [];
        await Promise.all(
            metrics.map((metric) => {
                // Remove any special characters from metric name
                // See https://docs.inductiveautomation.com/display/DOC80/Understanding+Metrics#
                if (typeof metric.name !== "undefined") {
                    metric.name = metric.name.replace(/[^\w_\s\'\-\:\(\)\/]+/g, "");

                    if (metric.type === sparkplugDataType.string) {
                        metric.value = metric.value?.toString() ?? "";
                    }

                    if (metric.value === "") {
                        metric.value = null;
                        metric.isNull = true;
                    }

                    // Resolve to nanoseconds. Use timestampNs when the driver
                    // has supplied sub-ms precision; otherwise normalise the
                    // ms timestamp (or fall back to now). Encode as an
                    // unsigned Long so the protobuf encoder writes a full
                    // uint64 without precision loss.
                    const rawTs = metric.timestamp;
                    const msTs = Long.isLong(rawTs)
                        ? BigInt((rawTs as Long).toString())
                        : (rawTs ?? this.#clock.now());
                    const ns = metric.timestampNs ?? normalizeToNanos(msTs);

                    // Create basic metric object
                    // A metric with no reading yet has no value at all. The
                    // encoder sets is_null only for null, and without
                    // is_null a signed integer decodes as 0.
                    const newMetric: sparkplugMetric = {
                        timestamp: ns_to_long(ns),
                        timestampNs: ns,
                        value: metric.value ?? null,
                        alias: metric.alias,
                        type: metric.type,
                        isTransient: metric.isTransient ?? false,
                    };
                    // Simulated-data markers are the one exception to
                    // the no-properties-on-data rule: they are small,
                    // only present on simulator payloads, and the
                    // historians tag points from them.
                    if (!birth && metric.properties?.simulated) {
                        newMetric.properties = {
                            simulated: metric.properties.simulated,
                            ...(metric.properties.run_id
                                ? { run_id: metric.properties.run_id }
                                : {}),
                        } as unknown as typeof metric.properties;
                    }
                    // If this is a birth certificate, we need to define the name, properties and alias
                    // If a data payload, only alias is used to save space.
                    if (birth) {
                        newMetric.name = metric.name;
                        newMetric.properties = metric.properties;
                        // Assign unique alias for this metric if not already defined
                        if (metric.alias === undefined) {
                            metric.alias = this.requestAlias();
                        }
                        newMetric.alias = metric.alias;
                    }
                    newMetrics.push(newMetric);
                }
            })
        );
        const payload: sparkplugPayload = {
            timestamp: ns_to_long(normalizeToNanos(this.#clock.now())),
            metrics: newMetrics,
        };
        if (birth) payload.uuid = UUIDs.Special.FactoryPlus;
        return payload;
    }

    requestAlias() {
        return this.#aliasCounter++;
    }

    /**
     * Publish NBIRTH Certificate
     */
    async #publishNBirth() {
        // Publish NBIRTH using this edge node's metrics
        this.#aliasCounter = 0;
        let payload = await this.#preparePayload(this.#metrics.array, true);
        payload.metrics.forEach((metric, index) => {
            this.#metrics.setAlias(index, metric.alias as number);
        });
        this.#client.publishNodeBirth(payload);
        this.emit('dbirth-all');
        log(`✨ NBIRTH published for ${this.#conf.address}`);
    }

    /**
     * Publish a DBIRTH certificate on behalf of a device
     * @param {string} deviceId The ID of the device we are sending this DBIRTH on behalf of.
     * @param {sparkplugMetric[]} metrics Array of metric objects to be included in the DBIRTH certificate
     */
    async publishDBirth(deviceId: string, metrics: sparkplugMetric[]) {
        // If we're offline, discard any DBirths
        if (this.isOnline) {
            // Prepare metrics for payload and Publish DBIRTH certificate, enabling compression if required.
            const payload = await this.#preparePayload(metrics, true);
            try {
                this.#client.publishDeviceBirth(deviceId, payload, {
                    compress: this.#metrics.getByName("Node Control/Payload Compression").value,
                });
                log(`👶 DBIRTH published for ${deviceId}.`);
            } catch (err) {
                console.log(err);
            }
        } else {
            log(`Skipping DBIRTH for ${deviceId} until we're connected to the Factory+ UNS.`);
        }
    }


    /**
     * Publish DDATA on behalf of connected device
     * @param {string} deviceId The name of the device we are publishing on behalf of
     * @param {sparkplugMetric[]} metrics Array of metric objects to be published
     */
    async publishDData(deviceId: string, metrics: sparkplugMetric[]) {
        // Prepare payload and publish metrics now!
        let payload = await this.#preparePayload(metrics);
        try {
            this.#client.publishDeviceData(deviceId, payload, {
                compress: this.#metrics.getByName("Node Control/Payload Compression").value,
            });
            // console.dir(payload, {depth: null});
            log(`Async DDATA published for ${deviceId}.`);
        } catch (err) {
            console.log(err);
        }
    }

    /**
     * Notify Sparkplug that device has died
     * @param {string} deviceId The name of the device we are publishing on behalf of
     */
    async publishDDeath(deviceId: string) {
        this.#client.publishDeviceDeath(deviceId, {timestamp: ns_to_long(normalizeToNanos(this.#clock.now()))});
        log(`💀 DDEATH published for ${deviceId}`);
    }

    /**
     * Publish metric as NDATA for this node
     * @param metrics
     */
    async #publishNData(metrics: sparkplugMetric | sparkplugMetric[]) {
        // Create payload
        let payload = {
            timestamp: ns_to_long(normalizeToNanos(this.#clock.now())),
            metrics: (Array.isArray(metrics) ? metrics : [metrics])
        };
        // Publish NDATA
        this.#client.publishNodeData(payload);
    }

    /**
     * Respond to a command to this Edge Node
     * @param {sparkplugPayload} payload Sparkplug payload object
     */
    async #handleNCmd(payload: sparkplugPayload) {
        // For each metric in payload
        logf('Handling NCMD: %O', {
            ...payload,
            body: payload.body?.toString(),
        });
        await Promise.all(
            payload.metrics.map(async (metric: sparkplugMetric) => {
                // If metric only has an alias, find it's name
                if (!metric.name) {
                    metric.alias = (metric.alias as Long).toNumber();
                    metric.name = this.#metrics.getByAlias(metric.alias).name;
                }
                log(`NCMD: ${metric.name} = ${metric.value}`);
                switch (metric.name) {
                    case "Node Control/Rebirth": // New Birth certificate requested
                        await this.#publishNBirth();
                        break;
                    case "Node Control/Reload Edge Agent Config": // Reload configuration by stopping the node
                        log('Config reload requested. Stopping...');

                        this.emit('stop');
                        break;
                    case "Node Control/Reboot": // Reboot Edge Node
                        break;
                    case "Node Control/Scout":
                        this.#handleScout(metric.value);
                        break;
                    default:
                        log(`Unhandled NCMD: ${metric.name}`);
                        break;
                }
            })
        );
    }

    /* An Edge Scout request. Anything that isn't a JSON object is
     * logged and ignored, because there is no request UUID to answer.
     * The ScoutManager checks the rest. */
    #handleScout (value: unknown) {
        let req: unknown;
        try {
            req = JSON.parse(String(value ?? ""));
        }
        catch (e) {
            console.error(`Ignoring a Node Control/Scout command that is not JSON: ${(e as Error).message}`);
            return;
        }
        if (req === null || typeof req != "object" || Array.isArray(req)) {
            console.error("Ignoring a Node Control/Scout command that is not a JSON object");
            return;
        }
        this.emit("scout", req);
    }

    /**
     * Stop the Sparkplug client
     */
    async stop() {
        this.#client.stop();
        this.isOnline = false;
    }

    /**
     * What to do when the client connects
     */
    onConnect() {
        log("Client connected.");
        // Update client online status
        this.isOnline = true;
    }

    /**
     * What to do when the client is trying to reconnect
     */
    onReconnect() {
        log("Client is trying to reconnect.");
    }

    /**
     * What to do when the client has gone offline
     */
    onOffline() {
        log("Client lost connection.");
        // Update client online status
        this.isOnline = false;
    }

    /**
     * What to do when the client receives an error
     * @param {Error} error Error
     */
    onError(error: Error) {
        log(`Client received error: ${error}`);
    }

    /**
     * What to do when the client has been asked to close
     */
    onClose() {
        log("Client connection closed.");
        // Update client online status
        this.isOnline = false;
    }
}
