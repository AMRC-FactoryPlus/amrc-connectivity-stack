/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import { v5 as uuidv5 } from "uuid";

import { log } from "./helpers/log.js";
import { inside_deadband } from "./helpers/deadband.js";
import { SparkplugNode } from "./sparkplugNode.js";
import * as UUIDs from "./uuids.js";
import {
    AddressList,
    Metrics,
    MetricValueError,
    parseNsTimestampFromPayload,
    parseSimTagsFromPayload,
    DecodedPayload,
    parseTimeStampFromPayload,
    sparkplugMetricProperties,
    parseValueFromPayload,
    processJSONBatchedPayload,
    serialisationType,
    sparkplugDataType,
    sparkplugMetric,
    sparkplugPayload,
    sparkplugTemplate
} from "./helpers/typeHandler.js";
import { EventEmitter } from "events";
import { Clock, system_clock, TimerHandle } from "./clock.js";
import { DerivedMetrics } from "./derived.js";
import { PreferredSources, PreferredSpec, Reading } from "./preferred.js";
import { ms_to_ns } from "@amrc-factoryplus/derived-metrics";
import Long from "long";
// import { UniqueDictionary } from "./helpers/uniquedictionary.js";

/**
 * Define structure of device options object which is passed to the Device class constructor
 */
export interface deviceOptions {
    deviceId: string,                 // The name/ID of the device
    pollInt: number                   // The polling interval for polled devices, in ms
    pubInterval: number               // Batch publish interval
    templates: sparkplugMetric[],     // An array of Sparkplug templates to be used by this device
    metrics: sparkplugMetric[],       // An array of metrics to be used by this device
    payloadFormat: serialisationType, // The format of the payloads produced by this device. Must be one of
    // serialisationType
    delimiter?: string                // An optional delimiter character if the payload is a delimited string type

    /* A device that reads through several connections (see
     * lib/edge-config.ts). Without these the device reads through the
     * one connection it is given, with the settings above. */
    connection?: string | null,       // The key of the first connection
    sources?: DeviceSource[],         // Every connection of the device, first first
    required?: string[],              // The keys of its required connections
    metricConnections?: (string | null | undefined)[], // Each metric's connection
    instance?: string,                // The device's Instance_UUID
    /* The Edge Agent's gather time in ms, which a derived metric's
     * Wait adds (section 7.3 of the derived metrics design). */
    gather?: number,
    /* Each metric's preferred source, if it has one, and the step
     * limit (docs/design/2026-12-10-preferred-source-design.md). */
    preferred?: (PreferredSpec | undefined)[],
    stepLimit?: number,
}

/* One connection of a device, with the settings the device reads its
 * payloads with. */
export interface DeviceSource {
    key:            string,
    conn:           DeviceConnection,
    pollInt:        number,
    payloadFormat:  serialisationType,
    delimiter?:     string,
    /* The connection's UUID and driver id, for its alert. */
    uuid?:          string,
    driverId?:      string,
    /* Whether its driver is polled, and its name, for derived metrics. */
    polled?:        boolean,
    name?:          string,
    /* Its preferredTimeout from the config, for a preferred source. */
    preferredTimeout?: number,
}

/* The state of a connection. "starting" runs from a start or a reload
 * until the driver first reports. See section 8.1 of
 * docs/design/2026-12-01-multiple-connections-design.md. */
export type ConnState = "starting" | "up" | "down";

/* A device's own view of one of its connections. */
interface Source extends DeviceSource {
    state:          ConnState,
    /* The addresses the device reads through this connection. */
    view:           AddressList,
    /* Whether the device reads anything through it. */
    active:         boolean,
    required:       boolean,
    subscribed:     boolean,
    /* Poll once the subscription is made, for a connection that came
     * up before the device had subscribed to it. */
    pollAfterSubscribe: boolean,
    /* The index of its alert's Active metric, if it has an alert. */
    alertIndex?:    number,
}

type Timer = TimerHandle | null | undefined;

/* When a connection's message for an address arrived: the clock's
 * milliseconds and nanoseconds, read together. */
export interface Received {
    ms: number,
    ns: bigint,
}

/* A connection that gathers several messages, each carrying one
 * address, into one data event passes this with it. Each address is
 * then read as if it had come alone, as it did: a metric with no path
 * reads the whole payload, which it only does for a message with one
 * address. A metric whose payload has no timestamp is stamped with
 * when its message arrived, not when the group is handled. */
export interface DataGroup {
    received: { [addr: string]: Received },
}

/**
 * DeviceConnection is a superclass which is to be extended to provide  metric access
 * to a specific type of device connection. All methods are empty templates and should be overloaded
 * by the child class.
 */
export abstract class DeviceConnection extends EventEmitter {
    _type: string
    /* The clock this connection reads and sets its timers on. */
    clock: Clock

    #intHandles: {
        [index: string]: TimerHandle
    }
    #subHandles: Map<string, any>

    /**
     * Basic class constructor, doesn't do much. Must emit a 'ready' event when complete.
     * @param type The type of connection
     * @param clock The clock to read and set timers on
     */
    constructor(type: string, clock: Clock = system_clock) {
        // Call constructor of parent class
        super();
        // Assign type to class attribute
        this._type = type;
        this.clock = clock;



        // Define object of polling interval handles for each device
        this.#intHandles = {};
        // Collection of subscription handles
        this.#subHandles = new Map();
        // Emit ready event
        /* XXX this has no listeners */
        this.emit('ready');
    }

    /**
     * Open the device connection. Must emit an 'open' event when finished.
     */
    open() {
        this.emit("open");
    }

    /**
     *
     * @param metrics Metrics object
     * @param payloadFormat Optional string denoting the payload format, must be one of serialisationType
     * @param delimiter Optional string specifying the delimiter character if needed
     */
    readMetrics(metrics: AddressList, payloadFormat?: string, delimiter?: string) {
        // This function must emit a data event with an argument containing the changed metrics
        // The format of this object must be {address: value, ...}
    }

    /**
     *
     * @param metrics Metrics object
     * @param writeCallback Function to call when write attempt complete
     * @param payloadFormat Optional string denoting the payload format, must be one of serialisationType
     * @param delimiter Optional string specifying the delimiter character if needed
     */
    writeMetrics(metrics: Metrics, writeCallback: Function, payloadFormat: serialisationType, delimiter?: string) {
        let err = null;
        // Do whatever connection specific stuff you need to in order to write to the device

        // Call the writeCallback when complete, setting the error if necessary
        writeCallback(err);
    }


    /**
     * Perform any setup needed to read from certain addresses, e.g. set
     * up MQTT subscriptions. This does not attempt to detect duplicate
     * requests.
     * @param addresses Addresses to start watching
     */
    async subscribe(addresses: string[]): Promise<any> {
        return null;
    }

    /**
     * Undo any setup performed by `subscribe`.
     * @param addresses Addresses to stop watching
     */
    async unsubscribe(handle: any): Promise<void> {
        return;
    }

    /**
     *
     * @param metrics Metrics object to watch
     * @param payloadFormat String denoting the format of the payload
     * @param delimiter String specifying the delimiter character if needed
     * @param interval Time interval between metric reads, in ms
     * @param deviceId The device ID whose metrics are to be watched
     * @param subscriptionStartCallback A function to call once the subscription has been setup
     */
    async startSubscription(metrics: AddressList, payloadFormat: serialisationType, delimiter: string, interval: number, deviceId: string, subscriptionStartCallback: Function) {
        this.#subHandles.set(deviceId,
            await this.subscribe(metrics.addresses));
        /* Only a positive interval polls. A connection with no poll
         * interval (every MQTT and UDP connection) passes undefined,
         * which setInterval takes as 1 ms, so it read every
         * millisecond: nothing for a built-in push connection, but a
         * poll message to a split driver each time. */
        if (interval > 0)
            this.#intHandles[deviceId] = this.clock.set_interval(() => {
                this.readMetrics(metrics, payloadFormat, delimiter);
            }, interval);
        subscriptionStartCallback();
    }

    /**
     * Stop a previously registered subscription for  metric changes.
     * @param deviceId The device ID we are cancelling the subscription for
     * @param stopSubCallback A function to call once the subscription has been cancelled
     */
    async stopSubscription(deviceId: string, stopSubCallback: Function) {
        this.clock.clear_interval(this.#intHandles[deviceId]);
        delete this.#intHandles[deviceId];
        await this.unsubscribe(this.#subHandles.get(deviceId));
        this.#subHandles.delete(deviceId);
        stopSubCallback();
    }


    /**
     * Close the device connection. Must emit a 'close' event.
     */
    close() {
        // ...
        this.emit("close");
    }
}


/**
 * Device class represents both the proprietary connection and Sparkplug connections for a device
 */
export class Device {

    #spClient: SparkplugNode                        // The sparkplug client
    /* Every connection of the device, by key, first connection first. */
    #sources: Map<string, Source> = new Map()
    /* The key a metric with no connection of its own reads through,
     * and the one a write to a metric that reads nothing goes to. */
    #first: string
    /* Set by stop(): the device takes no notice of its connections
     * closing after it. */
    #stopped = false
    _name: string                                   // The name of this device
    _metrics: Metrics                               // The metrics of this device
    _defaultMetrics: sparkplugMetric[]              // The default metrics common to all devices
    #isAlive: boolean                               // Whether this device is alive or not
    _isConnected: boolean                               // Whether this device is ready to publish or not
    #pubInterval: number                            // Batch interval for DATA packets
    #pubTimer: Timer                                // Batch timer
    #pubBuffer: sparkplugMetric[]                   // Batch buffer
    /* Checks every 100 ms for the connection to come up. Cleared when
     * it does, or by stop(), so a device whose driver never comes up
     * doesn't keep its old device graph alive across reloads. */
    #readyTimer: TimerHandle | null = null
    /* Payload failures already logged, by address and message, so a
     * device sent the same bad payload on every poll logs it once. */
    #failures = new Set<string>()
    //#deathTimer: ReturnType<typeof setTimeout>      // A "dead mans handle" or "watchdog" timer which triggers a DDEATH
    // if allowed to time out
    _payloadFormat: serialisationType               // The format of the payloads produced by this device
    _delimiter: string                              // String specifying the delimiter character if needed

    /* The clock the device stamps values with and sets its timers on. */
    #clock: Clock
    /* The device's derived metrics, if it has any. */
    #derived?: DerivedMetrics
    /* The device's preferred sources, if it has any. */
    #pref?: PreferredSources

    /**
     * @param spClient The Sparkplug node
     * @param devConn The device's one connection, for a device given no
     * sources in its options. Ignored when it has sources.
     * @param options The device's options
     * @param clock The clock to stamp values with and set timers on
     */
    constructor(spClient: SparkplugNode, devConn: DeviceConnection | null, options: deviceOptions,
        clock: Clock = system_clock)
    {
        this.#clock = clock;
        // Get sparkplug and device connections
        this.#spClient = spClient;
        const sources: DeviceSource[] = options.sources ?? [{
            key:            options.connection ?? "",
            conn:           devConn!,
            pollInt:        options.pollInt,
            payloadFormat:  options.payloadFormat,
            delimiter:      options.delimiter,
        }];
        this.#first = options.connection ?? sources[0]?.key ?? "";
        this._payloadFormat = options.payloadFormat;
        this._delimiter = "delimiter" in options ? options.delimiter || "" : "";
        // Set device name
        this._name = options.deviceId;
        this.#pubInterval = options.pubInterval;
        this.#pubBuffer = [];
        // Define default properties of device
        this._defaultMetrics = [
            {
                name: "Device Control/Polling Interval",
                value: options.pollInt,
                type: sparkplugDataType.uInt16,
                timestamp: clock.now(),
                isTransient: true,
                properties: {
                    method: {
                        value: "", type: sparkplugDataType.string,
                    }, address: {
                        value: "", type: sparkplugDataType.string,
                    }, path: {
                        value: "", type: sparkplugDataType.string,
                    }, friendlyName: {
                        value: "Device Polling Interval", type: sparkplugDataType.string,
                    }, engUnit: {
                        value: "ms", type: sparkplugDataType.string,
                    }, engLow: {
                        value: 0, type: sparkplugDataType.float,
                    }, engHigh: {
                        value: 1, type: sparkplugDataType.float,
                    }, tooltip: {
                        value: "Polling interval for device metrics in ms.", type: sparkplugDataType.string,
                    },
                },
            }, {
                name: "Device Control/Publish Interval",
                value: options.pubInterval,
                type: sparkplugDataType.uInt16,
                timestamp: clock.now(),
                isTransient: true,
                properties: {
                    method: {
                        value: "", type: sparkplugDataType.string,
                    }, address: {
                        value: "", type: sparkplugDataType.string,
                    }, path: {
                        value: "", type: sparkplugDataType.string,
                    }, friendlyName: {
                        value: "Device Publish Interval", type: sparkplugDataType.string,
                    }, engUnit: {
                        value: "ms", type: sparkplugDataType.string,
                    }, engLow: {
                        value: 0, type: sparkplugDataType.float,
                    }, engHigh: {
                        value: 1, type: sparkplugDataType.float,
                    }, tooltip: {
                        value: "Publish interval for device metrics in ms.", type: sparkplugDataType.string,
                    },
                },
            }, {
                name: "Device Control/Reboot",
                value: false,
                type: sparkplugDataType.boolean,
                timestamp: clock.now(),
                isTransient: true,
                properties: {
                    method: {
                        value: "", type: sparkplugDataType.string,
                    }, address: {
                        value: "", type: sparkplugDataType.string,
                    }, path: {
                        value: "", type: sparkplugDataType.string,
                    }, friendlyName: {
                        value: "Reboot Device", type: sparkplugDataType.string,
                    }, tooltip: {
                        value: "Issue a reboot device command.", type: sparkplugDataType.string,
                    },
                },
            }, {
                name: "Device Control/Rebirth",
                value: false,
                type: sparkplugDataType.boolean,
                timestamp: clock.now(),
                isTransient: true,
                properties: {
                    method: {
                        value: "", type: sparkplugDataType.string,
                    }, address: {
                        value: "", type: sparkplugDataType.string,
                    }, path: {
                        value: "", type: sparkplugDataType.string,
                    }, friendlyName: {
                        value: "Rebirth Device", type: sparkplugDataType.string,
                    }, tooltip: {
                        value: "Request a new device birth certificate.", type: sparkplugDataType.string,
                    },
                },
            },
        ];
        // Populate any template definitions in default Metric list
        if (options.templates && options.templates.length) {
            this.#populateTemplates(options.templates);
        }
        // Add default metrics to the device metrics object
        this._metrics = new Metrics(this._defaultMetrics, clock);
        /* Each read metric reads through its own connection, or the
         * first. A metric whose connection is not in the config (null)
         * reads nothing. */
        const conns = options.metricConnections
            ?? options.metrics.map(() => this.#first);
        const start = this._metrics.length;
        this._metrics.add(options.metrics, conns);

        /* A device with rules runs an engine, which adds an unpublished
         * metric for each distinct direct read before the connections
         * work out what the device reads through each. */
        try {
            this.#derived = DerivedMetrics.make({
                device:     options.deviceId,
                metrics:    this._metrics,
                start,
                count:      options.metrics.length,
                conns,
                first:      this.#first,
                sources:    sources.map(s => ({
                    key: s.key, polled: s.polled, pollInt: s.pollInt, name: s.name,
                })),
                clock,
                gather:     options.gather,
                on_results: ms => this.#bufferOrPublish(ms),
            });
        }
        catch (e) {
            console.log(`Device ${options.deviceId}: its derived metrics can't run: ${(e as Error).message}`);
        }

        /* A metric with a preferred source reads a second address, on
         * its preferred connection. That is not a read through the
         * connection for the alive rule (section 8.3 of the preferred
         * source design). */
        this.#pref = PreferredSources.make({
            device:     options.deviceId,
            instance:   options.instance ?? options.deviceId,
            metrics:    this._metrics,
            start,
            specs:      options.preferred ?? [],
            conns,
            connections: sources.map(s => ({
                key: s.key, uuid: s.uuid, driverId: s.driverId, timeout: s.preferredTimeout,
            })),
            clock,
            step_limit: options.stepLimit,
            host: {
                alive:          () => this._isConnected,
                state:          k => this.#sources.get(k)?.state ?? "down",
                take:           (i, r, ts, out) => this.#take(i, r, ts, out),
                null_metric:    (i, out) => this.#nullMetric(i, out),
                publish:        out => this.#publishOutside(out),
            },
        });

        const active = new Set(this._metrics.connectionKeys);
        this.#pref?.set_active(active);
        const required = new Set(options.required ?? []);
        for (const s of sources) {
            if (this.#sources.has(s.key)) continue;
            this.#sources.set(s.key, {
                ...s,
                state:              "starting",
                view:               { addresses: this.addressesOn(s.key) },
                active:             active.has(s.key),
                required:           required.has(s.key),
                subscribed:         false,
                pollAfterSubscribe: false,
            });
        }

        /* A device that reads through more than one connection has an
         * alert for each of them (section 8.4 of the design). */
        const alerting = [...this.#sources.values()].filter(s => s.active);
        if (alerting.length > 1)
            for (const s of alerting) {
                const alert = this.#alertMetrics(s, options.instance ?? options.deviceId);
                this._metrics.add(alert);
                s.alertIndex = this._metrics.length - 1;
            }

        // Flag to keep track of device online status
        this.#isAlive = false;

        // Flag for device to indicate when it is ready to publish DBIRTH and start DDATA publishing.
        // True while the device is alive by the rule in #aliveByRule.
        this._isConnected = false;

        // Create watchdog timer which, if allowed to elapse, will set the device as offline
        // This watchdog is kicked by several read/write functions below
        //this.#deathTimer = setTimeout(() => {
        //    this.#publishDDeath();
        //}, 10000);

        /* Subscribe on each connection once it is up. Checked every
         * 100 ms, as the device always has, so that a device with one
         * connection subscribes exactly when it did. */
        this.#readyTimer = this.#clock.set_interval(() => this.#subscribeReady(), 100);
    }

    /* The Alert schema instance for one connection of the device, as
     * the node's own alerts are built (sparkplugNode.ts). The instance
     * UUID comes from the device and the connection, since the
     * Directory tells alerts apart by that UUID alone. */
    #alertMetrics(s: Source, device: string): sparkplugMetric[] {
        const prefix = `Alerts/Connection/${s.driverId ?? s.key}`;
        const instance = uuidv5(
            [UUIDs.Special.V5Metric, device, s.uuid ?? s.key].join(":"),
            UUIDs.Special.FactoryPlus);
        const now = this.#clock.now();
        return [
            { name: `${prefix}/Schema_UUID`, type: sparkplugDataType.uuid,
                value: UUIDs.Schema.Alert, timestamp: now },
            { name: `${prefix}/Instance_UUID`, type: sparkplugDataType.uuid,
                value: instance, timestamp: now },
            { name: `${prefix}/Type`, type: sparkplugDataType.uuid,
                value: UUIDs.Alert.DeviceConnection, timestamp: now },
            { name: `${prefix}/Active`, type: sparkplugDataType.boolean,
                value: false, timestamp: now },
        ];
    }

    /** The addresses the device reads through a connection, its
     * preferred addresses included. */
    addressesOn(key: string): string[] {
        const own = this._metrics.addressesOn(key);
        const pref = this.#pref?.addresses_on(key);
        if (!pref?.length) return own;
        return [...new Set([...own, ...pref])];
    }

    /** The metrics that take their value from a preferred source now. */
    get preferredInUse(): string[] {
        return this.#pref?.in_use ?? [];
    }

    /** The state of each of the device's connections, by key. */
    get connectionStates(): { [key: string]: ConnState } {
        return Object.fromEntries([...this.#sources].map(([k, s]) => [k, s.state]));
    }

    /* The connections the alive rule looks at: the active ones, or all
     * of them for a device that reads nothing yet. */
    #ruled(): Source[] {
        const all = [...this.#sources.values()];
        const active = all.filter(s => s.active);
        return active.length ? active : all;
    }

    /* A device is alive when every required connection is up and at
     * least one of its active connections is up (section 8.2). */
    #aliveByRule(): boolean {
        const all = [...this.#sources.values()];
        return all.filter(s => s.required).every(s => s.state == "up")
            && this.#ruled().some(s => s.state == "up");
    }

    /**
     * A connection of the device has changed state. The device is
     * born when it becomes alive and dies when it stops being alive.
     * While it stays alive, a connection that goes down has its
     * metrics published once as null, and one that comes up is polled
     * once.
     * @param key The connection's key
     * @param state Its new state
     */
    _connectionState(key: string, state: ConnState) {
        if (this.#stopped) return;
        const s = this.#sources.get(key);
        if (!s || s.state == state) return;
        const old = s.state;
        s.state = state;

        const was = this._isConnected;
        const now = this.#aliveByRule();
        const pref = this.#pref;

        if (!now && was) {
            /* Every metric is back on its ordinary source, with
             * nothing published, as for any metric of a dead device. */
            pref?.reset();
        }
        /* A preferred source that leaves UP returns its metrics at
         * once, with the kept readings, while the device is alive. */
        const back: sparkplugMetric[] = [];
        pref?.connection_state(key, state, back);

        if (now && !was) {
            log(`✅ ${this._name} connected`);
            this._isConnected = true;
            /* The states of the connections first, then the engine
             * resumes, so the birth carries results from the inputs as
             * they are now (section 11.1 of the derived metrics design). */
            this.#applyStates();
            this.#derived?.resume();
            this._publishDBirth();
            return;
        }
        if (!now && was) {
            log(`❌ ${this._name} disconnected`);
            this.#derived?.pause();
            this.#publishDDeath();
            this._isConnected = false;
            return;
        }
        if (!now) return;
        if (!s.active) {
            this.#publishOutside(back);
            return;
        }

        /* Alive before and after: only this connection changed. */
        if (state == "down") {
            log(`${this._name}: connection ${key} is down; its metrics are null`);
            const changed = [...back, ...this.#nullMetrics(s)];
            /* The rules that use its inputs publish one null. */
            if (this.#derived) changed.push(...this.#derived.connection_down(key));
            const alert = this.#setAlert(s, true);
            if (alert) changed.push(alert);
            if (changed.length) this._publishDData(changed);
        }
        else if (state == "up") {
            const alert = this.#setAlert(s, false);
            if (back.length) {
                if (alert) back.push(alert);
                this.#publishOutside(back);
            }
            else if (alert) this._publishDData([alert]);
            /* Its readings may be held as null, or not yet read since
             * a start, so ask for them once. */
            this.#pollOnce(s);
        }
        void old;
    }

    /* At a birth: the metrics of a connection that is down are null,
     * and each alert says whether its connection is down. */
    #applyStates() {
        for (const s of this.#sources.values()) {
            if (s.state == "down" && s.active) this.#nullMetrics(s);
            if (s.state == "down") this.#derived?.mark_down(s.key);
            this.#setAlert(s, s.state == "down");
        }
    }

    /* Set every metric read through a connection to null. Returns the
     * metrics that were not null already. A metric whose preferred
     * source is in use stays as it is, and is null once it returns
     * (section 8.4 of the preferred source design). */
    #nullMetrics(s: Source): sparkplugMetric[] {
        const out: sparkplugMetric[] = [];
        const arr = this._metrics.array;
        const pref = this.#pref;
        for (let i = 0; i < arr.length; i++) {
            if (this._metrics.connectionOf(i) !== s.key) continue;
            if (arr[i].value === null || arr[i].unpublished) continue;
            const pm = pref?.of(i);
            if (pm) {
                if (!pm.in_use) this.#nullMetric(i, out);
                continue;
            }
            out.push({ ...this._metrics.setValueByIndex(i, null) });
        }
        return out;
    }

    /* The time of a metric's last published value, in ns. */
    #lastNs(index: number): bigint {
        const m = this._metrics.array[index];
        if (typeof m.timestampNs == "bigint") return m.timestampNs;
        return typeof m.timestamp == "number" ? BigInt(m.timestamp) * 1_000_000n : 0n;
    }

    /* Publish a metric with a preferred source as null, after its last
     * published value (section 7.4 of the preferred source design). */
    #nullMetric(index: number, out: sparkplugMetric[]) {
        if (this._metrics.array[index].value === null) return;
        const last = this.#lastNs(index);
        const now = this.#clock.now_ns();
        const ts = now > last ? now : last + 1n;
        out.push({ ...this._metrics.setValueByIndex(index, null, Number(ts / 1_000_000n), ts) });
    }

    /* A reading of a metric with a preferred source, taken at ts: the
     * rule engine gets it, and then the change test and deadband
     * decide whether it is published, as for any read metric. */
    #take(index: number, r: Reading, ts: bigint, out: sparkplugMetric[]) {
        const metric = this._metrics.array[index];
        const derived = this.#derived;
        if (derived?.is_input(index))
            derived.sample(index, r.value, ts, r.arrival,
                r.sim?.simulated ? { simulated: true, run_id: r.sim.run_id } : undefined);
        let value = r.value;
        if (typeof value === "bigint") value = Long.fromString(value.toString());
        if ((value || value === 0 || value === false)
            && metric.value !== value && !inside_deadband(metric, value))
        {
            const updated = {
                ...this._metrics.setValueByIndex(index, value, Number(ts / 1_000_000n), ts),
            };
            if (r.sim?.simulated)
                updated.properties = {
                    ...(updated.properties ?? {}),
                    simulated: { type: sparkplugDataType.boolean, value: true },
                    ...(r.sim.run_id ? {
                        run_id: { type: sparkplugDataType.string, value: r.sim.run_id },
                    } : {}),
                } as sparkplugMetricProperties;
            out.push(updated);
        }
    }

    /* A reading as the preferred sources take it. ts is the payload's
     * own time, if it gave one. */
    #reading(value: any, ts: bigint | undefined, arrival: bigint, wall: number,
        sim?: { simulated?: boolean, run_id?: string }): Reading
    {
        return { value, ts: ts ?? arrival, stamped: ts !== undefined, arrival, wall,
            sim: sim?.simulated ? { simulated: true, run_id: sim.run_id } : undefined };
    }

    /* Publish metrics the preferred sources changed outside a delivery,
     * with the results of the rules that use them. */
    #publishOutside(out: sparkplugMetric[]) {
        if (!this._isConnected) return;
        if (this.#derived && out.length) out.push(...this.#derived.end_batch());
        if (out.length) this.#bufferOrPublish(out);
    }

    /**
     * A driver reported a status. Only the preferred sources look at
     * it, for the Driver fault of a preferred-only connection.
     * @param key The connection's key
     * @param status The status
     */
    _driverStatus(key: string, status: string) {
        if (this.#stopped || !this.#pref?.uses(key)) return;
        const out: sparkplugMetric[] = [];
        this.#pref.driver_status(key, status, out);
        this.#publishOutside(out);
    }

    /* Set a connection's alert. Returns the Active metric if it
     * changed. */
    #setAlert(s: Source, active: boolean): sparkplugMetric | undefined {
        if (s.alertIndex === undefined) return;
        const m = this._metrics.array[s.alertIndex];
        if (m.value === active) return;
        return { ...this._metrics.setValueByIndex(s.alertIndex, active) };
    }

    /* Ask a connection's driver to read the device's addresses on it
     * once, or once the device has subscribed to it. */
    #pollOnce(s: Source) {
        if (!s.view.addresses.length) return;
        if (!s.subscribed) {
            s.pollAfterSubscribe = true;
            return;
        }
        s.conn.readMetrics(s.view, s.payloadFormat, s.delimiter ?? "");
    }

    /* Subscribe on each connection that is up and not yet subscribed:
     * the first connection, as a device always has, and each other
     * connection the device reads through. */
    #subscribeReady() {
        let waiting = false;
        for (const s of this.#sources.values()) {
            if (s.subscribed || (s.key != this.#first && !s.active
                && !this.#pref?.uses(s.key))) continue;
            if (s.state != "up") {
                waiting = true;
                continue;
            }
            this.#subscribe(s);
        }
        if (!waiting) this.#stopReadyTimer();
    }

    /**
     * Handle a connection's data.
     * @param obj The payloads, by address
     * @param parseVals Whether the payloads need decoding
     * @param group When each address's message arrived, for a gathered group
     * @param key The connection the data came through. Only the metrics
     * read through it are looked at, and its payload format decodes
     * them. The first connection if not given.
     */
    _handleData(obj: { [p: string]: any }, parseVals: boolean, group?: DataGroup, key?: string) {
        const source = this.#sources.get(key ?? this.#first);
        const conn = source?.key ?? key ?? this.#first;
        const payloadFormat = source?.payloadFormat ?? this._payloadFormat;
        const delimiter = source ? source.delimiter || "" : this._delimiter;
        // Array to keep track of values that changed
        let changedMetrics: sparkplugMetric[] = [];
        // A metric with no path reads the whole payload, which only makes
        // sense for a message carrying one address. A group is many such
        // messages, so each of its addresses counts as one. Counted once
        // here, not per metric: a group can hold thousands of addresses.
        const alone = group !== undefined || Object.keys(obj).length == 1;
        const derived = this.#derived;
        const pref = this.#pref;
        /* A metric's preferred readings are applied before its ordinary
         * readings, so two sources on one connection never put values
         * of both in one data message (section 7.6 of the preferred
         * source design). */
        if (pref?.uses(conn))
            this.#preferredReadings(obj, parseVals, group, conn, payloadFormat,
                delimiter, alone, changedMetrics);
        // Iterate through each key in obj
        for (let addr in obj) {
            // Every metric read from this address, whatever its path
            let indices: number[] = [];
            // How many of them have been read, for a reader that throws
            let read = 0;
            try {
                indices = this._metrics.getPathsForAddr(addr, conn)
                    .flatMap(path => this._metrics.getIndicesByAddrPath(addr, path, conn));
                // Decode the payload at most once, for every metric on it
                const decoded = new DecodedPayload(obj[addr]);
                // JSON (Batched) reads a JSON object exactly as plain JSON
                // does, so one device can take topics that carry single
                // objects and topics that carry arrays of items. Anything
                // else that is not an array (null, a number, a string, a
                // boolean) is neither, so it is logged and dropped as it
                // always was, as is a payload that is not valid JSON.
                let format = payloadFormat;
                if (parseVals && format === serialisationType.JSONBatched && indices.length) {
                    const { value, err } = decoded.json_result();
                    if (!err && typeof value === "object" && value !== null
                        && !Array.isArray(value))
                        format = serialisationType.JSON;
                }
                // When this address's message arrived, for the samples
                // a rule takes (section 7.1 of the derived metrics design)
                const arrival = group?.received[addr]?.ns ?? this.#clock.now_ns();
                const wall = group?.received[addr]?.ms ?? this.#clock.now();
                // Iterate through each metric
                indices.forEach((index) => {
                    read++;
                    const metric = this._metrics.array[index];
                    // A metric with a preferred source, if it has one
                    const pm = pref?.of(index);
                    // Whether a rule takes this metric's readings
                    const input = derived?.is_input(index) ?? false;
                    // If the metric can be read i.e. GET method
                    if (typeof metric.properties !== "undefined" && (metric.properties.method.value as string).search(
                        /^GET/g) > -1) {
                        // If the value is not to be parsed, or if so a path to the value is provided or there is only one
                        // value
                        if (!parseVals || (parseVals && ((typeof metric.properties.path !== "undefined" && metric.properties.path.value) || alone))) {
                            // Handle JSON (Batched) format explicitly
                            if (parseVals && format === serialisationType.JSONBatched) {
                                // The payload as JSON, parsed once per message
                                const { value: payload, err } = decoded.json_result();
                                if (err) {
                                    log(`Failed to parse JSON (Batched) payload: ${err}`);
                                    if (input) derived!.invalid(index, `the payload is not JSON: ${err}`, arrival);
                                    return;
                                }

                                // Process the batched payload
                                const batchResults = processJSONBatchedPayload(payload, metric);

                                // Create a metric for each item in the batch
                                batchResults.forEach(result => {
                                    const { value, timestamp, timestampNs } = result;

                                    if (pm) {
                                        if (value !== null && value !== undefined)
                                            pref!.ordinary(pm, this.#reading(value,
                                                timestampNs ?? (timestamp ? ms_to_ns(timestamp) : undefined),
                                                arrival, wall), changedMetrics);
                                        return;
                                    }

                                    // Every item is a sample, changed or not
                                    if (input)
                                        derived!.sample(index, value,
                                            timestampNs ?? (timestamp ? ms_to_ns(timestamp) : arrival),
                                            arrival);
                                    if (metric.unpublished) return;

                                    // Test if the value is a bigint and convert it to a Long
                                    let processedValue = value;
                                    if (typeof processedValue === "bigint") {
                                        processedValue = Long.fromString(processedValue.toString());
                                    }

                                    // If it has a sensible value, is different from the current value
                                    // and has moved outside the metric's deadband.
                                    // false is a value: without it a Boolean metric never published false,
                                    // and so never published again after its first true.
                                    if ((processedValue || processedValue === 0 || processedValue === false)
                                        && (metric.value !== processedValue)
                                        && !inside_deadband(metric, processedValue)) {
                                        // Create a copy of the metric with the new value and timestamp.
                                        // timestampNs takes precedence for sub-ms precision, same as
                                        // the non-batched JSON path.
                                        const updatedMetric = {
                                            ...this._metrics.setValueByIndex(index, processedValue,
                                                timestamp || group?.received[addr]?.ms || this.#clock.now(), timestampNs)
                                        };

                                        // Add to the list of changed metrics
                                        changedMetrics.push(updatedMetric);
                                    }
                                });
                            } else {
                                // Standard processing for all other payload formats
                                let newVal;
                                try {
                                    newVal = parseVals ? parseValueFromPayload(decoded,
                                        metric,
                                        format,
                                        delimiter
                                    ) : obj[addr];
                                }
                                catch (e) {
                                    if (!(e instanceof MetricValueError)) throw e;
                                    this.#metricFailed(addr, metric.name, e.message);
                                    if (input) derived!.invalid(index, e.message, arrival);
                                    return;
                                }

                                // A String metric given an array or object gets no
                                // value: the payload format or path is wrong for it.
                                // The other metrics on the address carry on.
                                if (metric.type === sparkplugDataType.string && typeof newVal === 'object' && newVal !== null && !Buffer.isBuffer(newVal)) {
                                    this.#metricFailed(addr, metric.name,
                                        `it is a String but the payload gives it `
                                        + `${Array.isArray(newVal) ? "an array" : "an object"}. `
                                        + `Check the payload format and the metric's path`);
                                    if (input) derived!.invalid(index,
                                        `the payload gives it ${Array.isArray(newVal) ? "an array" : "an object"}`,
                                        arrival);
                                    newVal = null;
                                }

                                // A metric with a preferred source has its
                                // timestamp read on every reading, for the
                                // choice of source and the time order rule.
                                if (pm) {
                                    if (newVal !== null && newVal !== undefined) {
                                        const ts = parseTimeStampFromPayload(decoded, metric, format, delimiter);
                                        const tsNs = parseNsTimestampFromPayload(decoded, metric, format);
                                        pref!.ordinary(pm, this.#reading(newVal,
                                            tsNs ?? (ts ? ms_to_ns(ts) : undefined), arrival, wall,
                                            parseSimTagsFromPayload(decoded, format)), changedMetrics);
                                    }
                                    return;
                                }

                                // A rule takes every reading, changed or not, with
                                // its timestamp, before the change check. Only the
                                // inputs have their timestamp read on an unchanged
                                // value.
                                if (input && newVal !== null && newVal !== undefined) {
                                    const ts = parseTimeStampFromPayload(decoded, metric, format, delimiter);
                                    const tsNs = parseNsTimestampFromPayload(decoded, metric, format);
                                    const sim = parseSimTagsFromPayload(decoded, format);
                                    derived!.sample(index, newVal,
                                        tsNs ?? (ts ? ms_to_ns(ts) : arrival), arrival,
                                        sim.simulated ? { simulated: true, run_id: sim.run_id } : undefined);
                                }
                                // A direct read is never stored or published.
                                if (metric.unpublished) return;

                                // Test if the value is a bigint and convert it to a Long. This is a hack to ensure that the
                                // Tahu library works - it only accepts Longs, not bigints.
                                if (typeof newVal === "bigint") {
                                    newVal = Long.fromString(newVal.toString());
                                }

                                // If it has a sensible value, is different from the current value
                                // and has moved outside the metric's deadband
                                if (
                                    (newVal || newVal == 0)
                                    && (metric.value !== newVal)
                                    && !inside_deadband(metric, newVal)
                                ) {
                                    // Extract timestamps from the payload if provided.
                                    // timestampNs takes precedence for sub-ms precision;
                                    // timestamp is the ms fallback.
                                    const timestamp = parseTimeStampFromPayload(decoded,
                                        metric,
                                        format,
                                        delimiter
                                    );
                                    const timestampNs = parseNsTimestampFromPayload(decoded,
                                        metric,
                                        format
                                    );

                                    // With no timestamp in the payload the metric is
                                    // stamped now, or, in a group, when its message
                                    // arrived, which is when it would have been
                                    // handled had it come alone.
                                    const at = timestamp ? undefined : group?.received[addr];

                                    // Update the metric value and push it to the array of changed metrics
                                    const updated = {
                                        ...(this._metrics.setValueByIndex(index,
                                            newVal,
                                            timestamp || at?.ms,
                                            timestampNs ?? at?.ns))
                                    };
                                    // Simulated-data markers ride each
                                    // payload and go out as metric
                                    // properties so the historians can
                                    // tag the points.
                                    const simTags = parseSimTagsFromPayload(
                                        decoded, format);
                                    if (simTags.simulated) {
                                        updated.properties = {
                                            ...(updated.properties ?? {}),
                                            simulated: {
                                                type: sparkplugDataType.boolean,
                                                value: true,
                                            },
                                            ...(simTags.run_id ? {
                                                run_id: {
                                                    type: sparkplugDataType.string,
                                                    value: simTags.run_id,
                                                },
                                            } : {}),
                                        } as sparkplugMetricProperties;
                                    }
                                    changedMetrics.push(updated);
                                }
                            }
                        }
                    }
                })
            }
            catch (e) {
                this.#payloadFailed(addr, e);
                /* The inputs of this address not yet read are invalid,
                 * and those already read keep their samples. The one
                 * being read when it threw is among them. */
                if (derived) {
                    const why = `the payload could not be read: ${e instanceof Error ? e.message : String(e)}`;
                    const at = group?.received[addr]?.ns ?? this.#clock.now_ns();
                    for (const i of indices.slice(Math.max(read - 1, 0)))
                        derived.invalid(i, why, at);
                }
            }
        }
        /* The units that are due run once per delivery, and their
         * results leave with the readings that caused them. */
        if (derived) changedMetrics.push(...derived.end_batch());
        // If any metrics have changed
        if (changedMetrics.length) {
            // Publish the changes
            this.#bufferOrPublish(changedMetrics);
        }

        // Kick the watchdog timer to prevent the device dying
        this._refreshDeathTimer();
    }

    /* Decode the preferred readings of one delivery, and hand each to
     * the preferred sources. A null, a path that matches nothing and a
     * value that does not convert are not readings. */
    #preferredReadings(obj: { [p: string]: any }, parseVals: boolean,
        group: DataGroup | undefined, conn: string, payloadFormat: serialisationType,
        delimiter: string, alone: boolean, out: sparkplugMetric[])
    {
        const pref = this.#pref!;
        for (const addr in obj) {
            const pms = pref.on(conn, addr);
            if (!pms) continue;
            try {
                const decoded = new DecodedPayload(obj[addr]);
                let format = payloadFormat;
                if (parseVals && format === serialisationType.JSONBatched) {
                    const { value, err } = decoded.json_result();
                    if (!err && typeof value === "object" && value !== null && !Array.isArray(value))
                        format = serialisationType.JSON;
                }
                const arrival = group?.received[addr]?.ns ?? this.#clock.now_ns();
                const wall = group?.received[addr]?.ms ?? this.#clock.now();
                for (const pm of pms) {
                    const shadow = pm.shadow;
                    if (parseVals && !pm.path && !alone) continue;
                    if (parseVals && format === serialisationType.JSONBatched) {
                        const { value: payload, err } = decoded.json_result();
                        if (err) continue;
                        for (const { value, timestamp, timestampNs } of processJSONBatchedPayload(payload, shadow)) {
                            if (value === null || value === undefined) continue;
                            pref.preferred(pm, this.#reading(value,
                                timestampNs ?? (timestamp ? ms_to_ns(timestamp) : undefined),
                                arrival, wall), out);
                        }
                        continue;
                    }
                    let value;
                    try {
                        value = parseVals
                            ? parseValueFromPayload(decoded, shadow, format, delimiter)
                            : obj[addr];
                    }
                    catch (e) {
                        if (!(e instanceof MetricValueError)) throw e;
                        this.#metricFailed(addr, shadow.name, e.message);
                        continue;
                    }
                    if (value === null || value === undefined) continue;
                    if (shadow.type === sparkplugDataType.string && typeof value === "object"
                        && !Buffer.isBuffer(value)) continue;
                    const ts = parseTimeStampFromPayload(decoded, shadow, format, delimiter);
                    const tsNs = parseNsTimestampFromPayload(decoded, shadow, format);
                    pref.preferred(pm, this.#reading(value,
                        tsNs ?? (ts ? ms_to_ns(ts) : undefined), arrival, wall,
                        parseSimTagsFromPayload(decoded, format)), out);
                }
            }
            catch (e) {
                this.#payloadFailed(addr, e);
            }
        }
    }

    #stopReadyTimer() {
        if (this.#readyTimer === null) return;
        this.#clock.clear_interval(this.#readyTimer);
        this.#readyTimer = null;
    }

    /* A payload that made a reader throw. Its address is skipped and the
     * rest of the message is handled, so one bad payload can't stop the
     * device's other addresses or the other devices, or, on a split
     * driver, where data is handed over from a setImmediate, end the
     * process. Each distinct failure is logged once per device. */
    #payloadFailed(addr: string, e: unknown) {
        const why = e instanceof Error ? e.message : String(e);
        const key = `${addr}\n${why}`;
        if (this.#failures.has(key)) return;
        this.#failures.add(key);
        /* The console, not the debug log: an operator needs to see
         * that a device's data is being dropped. */
        console.log(`Device ${this._name}: skipped a payload on address ${addr} `
            + `that could not be read: ${why}. Later payloads that fail `
            + `the same way are not logged.`);
    }

    /* A metric that can't take the value its payload gives it. It keeps
     * its last value, and the address's other metrics are read as usual.
     * Logged to the console once per metric and reason, as above. */
    #metricFailed(addr: string, name: string | undefined, why: string) {
        const key = `${addr}\n${name}\n${why}`;
        if (this.#failures.has(key)) return;
        this.#failures.add(key);
        console.log(`Device ${this._name}: metric ${name} on address ${addr} `
            + `gets no value: ${why}. Later values that fail the same way `
            + `are not logged.`);
    }

    // Kick the watchdog timer to prevent the device dying
    _refreshDeathTimer() {
        // Reset timeout to it's initial value
        //this.#deathTimer.refresh();
    }

    /**
     * Adds a template definition to the list of default metrics for this device type
     * @param templates List of define templates which the device will utilise
     */
    #populateTemplates(templates: sparkplugMetric[]) {
        templates.forEach((template) => {
            let newTemplate: sparkplugMetric = {
                name: template.name, type: sparkplugDataType.template, value: {
                    isDefinition: true, metrics: []
                },
            };
            if ("properties" in template) {
                newTemplate.properties = template.properties;
            }
            (template.value as sparkplugTemplate).metrics.forEach((metric: sparkplugMetric) => {
                (newTemplate.value as sparkplugTemplate).metrics.push(metric);
            });
            this._defaultMetrics.push(newTemplate);
        });
    }


    /**
     * The device's first connection has gone down. A device given one
     * connection is told this way.
     */
    _deviceDisconnected() {
        this._connectionState(this.#first, "down");
    }

    /**
     * The device's first connection has come up.
     */
    _deviceConnected() {
        this._connectionState(this.#first, "up");
    }

    /**
     *  Read metrics from device connection
     */
    #readMetricsOnce() {
        // Request tag read from each connection that is up
        for (const s of this.#sources.values())
            if (s.state == "up" && s.subscribed && s.view.addresses.length)
                s.conn.readMetrics(s.view, s.payloadFormat, s.delimiter ?? "");
    }

    /**
     * Start the subscription on one connection, with only the
     * addresses the device reads through it and that connection's poll
     * interval.
     */
    #subscribe(s: Source) {
        s.subscribed = true;

        // Get the polling interval time from config
        /* XXX bmz: The Manager only configures a single polling
         * interval per connection, so we could run a single poll loop
         * over all devices. However instead each device runs its own
         * poll loop. */
        // Request subscription from device connection and save interval handle
        s.conn.startSubscription(s.view,
            s.payloadFormat,
            s.delimiter ?? "",
            s.pollInt,
            this._name,
            () => {
                log(`Started subscription to metrics changes for ${this._name} with ${s.pollInt} ms interval.`);
            }
        );
        if (s.pollAfterSubscribe) {
            s.pollAfterSubscribe = false;
            if (s.state == "up") this.#pollOnce(s);
        }
        if (this.#pubInterval && !this.#pubTimer) {
            this.#pubTimer = this.#clock.set_interval(
                () => this.#publishBuffer(),
                this.#pubInterval);
            log(`Started buffered publish for ${this._name} with ${this.#pubInterval} ms interval.`);
        }
    }

    /**
     * Stop subscription for tag value changes
     */
    _stopMetricSubscription() {
        const stopping = [...this.#sources.values()]
            .filter(s => s.subscribed || s.key == this.#first);
        let left = stopping.length;
        // Stop subscription for this devices interval handle
        for (const s of stopping) {
            s.subscribed = false;
            s.conn.stopSubscription(this._name, () => {
                log(`Stopped metric change subscription for ${this._name}`);
                if (--left > 0) return;
                if (this.#pubTimer) {
                    this.#clock.clear_interval(this.#pubTimer);
                    this.#pubTimer = null;
                    this.#publishBuffer();
                }
            });
        }
    }

    #bufferOrPublish(metrics: sparkplugMetric[]) {
        if (this.#pubTimer) {
            this.#pubBuffer.push(...metrics);
        }
        else {
            this._publishDData(metrics);
        }
    }

    #publishBuffer() {
        this._publishDData(this.#pubBuffer);
        this.#pubBuffer = [];
    }

    /**
     * Request tag values to be written to device using device connection.
     * A command is split by the connection of each metric it names, and
     * each part goes to its own connection. A part whose connection is
     * not up, or any part while the device is dead, fails at once.
     * @param {sparkplugMetric[]} metrics Array of tag objects to write
     */
    #writeMetrics(metrics: Metrics) {
        const parts = new Map<string | null, sparkplugMetric[]>();
        for (const m of metrics.array) {
            const index = this._metrics.array.findIndex(x => x.name === m.name);
            const own = index < 0 ? undefined : this._metrics.connectionOf(index);
            /* A metric that reads nothing (a static one) goes to the
             * first connection, which refuses it as it always has. */
            const key = own === undefined ? this.#first : own;
            const part = parts.get(key) ?? [];
            part.push(m);
            parts.set(key, part);
        }

        for (const [key, part] of parts) {
            const s = key === null ? undefined : this.#sources.get(key);
            const why = !this._isConnected ? "the device is offline"
                : !s ? "its connection is not in the Edge Agent config"
                : s.state != "up" ? `connection ${key} is ${s.state == "down" ? "down" : "starting"}`
                : undefined;
            if (why) {
                for (const m of part)
                    console.log(`${this._name}: write of ${m.name} failed: ${why}. `
                        + `The value was not reported.`);
                continue;
            }
            this.#writePart(s!, new Metrics(part, this.#clock));
        }
    }

    /* Write the metrics of one connection. */
    #writePart(s: Source, metrics: Metrics) {
        // Write metrics to physical device
        s.conn.writeMetrics(metrics, (err: Error, written?: sparkplugMetric[]) => {
            /* A connection that waits for the driver to confirm each
             * write says which metrics were written. */
            if (written)
                return this.#reportWritten(err, written);
            if (!err) {
                /* A value written to a metric with a preferred source
                 * is an ordinary reading of it. */
                const pref: sparkplugMetric[] = [];
                const plain = metrics.array.filter(m =>
                    m.name === undefined || !this.#writtenPreferred(m.name, m.value, pref));
                plain.forEach((metric, i) => {
                    if (typeof metric.name !== "undefined") {
                        // Update metric value
                        this._metrics.setValueByName(metric.name, metric.value);
                        plain[i] = this._metrics.getByName(metric.name);
                    }
                })
                // Publish new metric value, with the results of the
                // rules that use them
                const changed = [...plain, ...pref, ...this.#written(plain)];
                if (changed.length) this._publishDData(changed);
                log(`Metric values written to ${this._name}`);
                // Kick watchdog
                this._refreshDeathTimer();
            } else {
                console.log(err);
            }
        }, s.payloadFormat);

    }

    /**
     * Report metrics the driver has confirmed it wrote. The value is
     * set and published now, so it carries the time of the
     * confirmation. A failed write reports nothing and leaves the old
     * value in place.
     * @param err Why a write failed, if it did
     * @param written The metrics written, with their new values
     */
    #reportWritten(err: Error | undefined, written: sparkplugMetric[]) {
        if (err)
            console.log(`${this._name}: ${err.message}`);
        const named = written.filter(m => typeof m.name !== "undefined");
        if (!named.length) return;

        const pref: sparkplugMetric[] = [];
        const metrics = named
            .filter(m => !this.#writtenPreferred(m.name!, m.value, pref))
            .map(m => {
                this._metrics.setValueByName(m.name!, m.value);
                return this._metrics.getByName(m.name!);
            });
        const changed = [...metrics, ...pref, ...this.#written(metrics)];
        if (changed.length) this._publishDData(changed);
        log(`Metric values written to ${this._name}`);
        this._refreshDeathTimer();
    }

    /* A value written to a metric with a preferred source is one of its
     * ordinary readings (section 9 of the preferred source design):
     * kept while the preferred source is in use, and otherwise taken
     * with the time order rule. Returns false for any other metric. */
    #writtenPreferred(name: string, value: any, out: sparkplugMetric[]): boolean {
        const i = this._metrics.indexOf(name);
        const pm = i === undefined ? undefined : this.#pref?.of(i);
        if (!pm) return false;
        const now = this.#clock.now_ns();
        this.#pref!.ordinary(pm, this.#reading(value, undefined, now, this.#clock.now()), out);
        return true;
    }

    /* A value the write path stores is a sample of each rule that uses
     * the metric (section 7.1 of the derived metrics design). Returns
     * the results to publish with the written values. */
    #written(metrics: sparkplugMetric[]): sparkplugMetric[] {
        const derived = this.#derived;
        if (!derived) return [];
        for (const m of metrics) {
            const i = m.name === undefined ? undefined : this._metrics.indexOf(m.name);
            if (i === undefined || !derived.is_input(i)) continue;
            const now = this.#clock.now_ns();
            derived.sample(i, m.value, m.timestampNs ?? now, now);
        }
        return derived.end_batch();
    }

    /** The metrics a birth carries: all but the direct reads of rules. */
    get publishedMetrics(): sparkplugMetric[] {
        const arr = this._metrics.array;
        return this.#derived ? arr.filter(m => !m.unpublished) : arr;
    }

    /**
     * Publish Sparkplug DBIRTH certificate
     */
    _publishDBirth(readRequired = false) {
        if (this._isConnected) {
            if (readRequired) {
                this.#readMetricsOnce();
            }

            this.#spClient.publishDBirth(this._name, this.publishedMetrics).then(() => {
                this.#isAlive = true;
            });

        } else {
            log('🕣 DBIRTH requested but device not connected');
        }
    }

    /**
     * Publish Sparkplug DDATA for metrics
     * @param {sparkplugMetric[]} metrics Array of tag objects to push
     */
    _publishDData(metrics: sparkplugMetric[]) {
        if (this.#isAlive) {
            // Publish DDATA. A failure to publish is logged: it must
            // not end the process through an unhandled rejection.
            const sent: any = this.#spClient.publishDData(this._name, metrics);
            sent?.catch?.((e: unknown) =>
                console.log(`${this._name}: DDATA was not published: ${(e as Error)?.message ?? e}`));

        } else {
            // If device is not alive, publish DBIRTH first
            this._publishDBirth();
        }
    }

    /**
     * Request device death certificate to be published by Sparkplug client
     */
    #publishDDeath() {
        if (this._isConnected) {
            this.#spClient.publishDDeath(this._name);
            this.#isAlive = false;
        }
    }

    /**
     * Stop device
     */
    stop() {

        this.#stopReadyTimer();
        /* The engine's snapshot is taken and its timers stopped in one
         * synchronous call, before the subscriptions close. */
        this.#derived?.stop();
        this.#pref?.stop();
        this._stopMetricSubscription();
        /* A device that has stopped publishes its death once, here,
         * and takes no notice of its connections closing after it. */
        if (!this.#stopped) {
            this.#publishDDeath();
            this._isConnected = false;
            this.#stopped = true;
        }

        // Stop the watchdog timer so that we can instantly stop
        //clearTimeout(this.#deathTimer);
    }


    /**
     * Reboot device
     */
    #reboot() {
        log("Reboot not yet implemented");
    }

    /**
     * Perform required actions from DCMD request from Sparkplug client
     * @param {sparkplugPayload} payload Incoming DCMD payload from Sparkplug client
     */
    _handleDCmd(payload: sparkplugPayload) {
        // Define list to hold metrics that need to be updated
        let metricsToWrite: sparkplugMetric[] = [];
        // await Promise.all(
        //   payload.metrics.map(async (metric) => {
        for (let i = 0; i < payload.metrics.length; i++) {
            let metric = payload.metrics[i];
            // For each metric in payload...
            // If metric only has alias, find it's name
            if (!metric.name) {
                metric.alias = (metric.alias as Long).toNumber();
                metric.name = this._metrics.getByAlias(metric.alias).name;
            }

            log(`DCMD: ${metric.name} = ${metric.value}`);
            switch (metric.name) {
                case "Device Control/Reboot": // Request to reboot device
                    if (metric.value) {
                        this.#reboot();
                    }
                    break;

                case "Device Control/Rebirth": // New DBIRTH certificate requested
                    if (metric.value) {
                        log(`${this._name} rebirth requested`)
                        this._publishDBirth();
                    }
                    break;

                case "Device Control/Polling Interval":
                case "Device Control/Publish Interval":
                    /* These metrics are now read-only. With central
                     * configs it isn't practical to persist the
                     * changes. */
                    log(`${this._name} Ignoring CMD to read-only metric`);
                    break;

                default:
                    if (typeof metric.name !== "undefined") {
                        /* A derived metric's value comes from its rule,
                         * and a direct read is not published, so
                         * neither can be written. */
                        const at = this._metrics.indexOf(metric.name);
                        if (at !== undefined && (this.#derived?.is_derived(at)
                            || this._metrics.array[at].unpublished))
                        {
                            this.#derived?.refuse_write(metric.name);
                            break;
                        }
                        // Requests to change tag values
                        let oldMetric = this._metrics.getByName(metric.name);

                        // If metric value arrives as long, turn it into a JS double
                        if (Long.isLong(metric.value)) {
                            metric.value = (metric.value as Long).toNumber();
                        }
                        // Create copy of tag with new value
                        // Don't directly copy the tag as the value is
                        // immediately applied and the RbE breaks!
                        const newMetric = {
                            ...oldMetric, value: metric.value
                        };

                        metricsToWrite.push(newMetric);
                    }
                    break;
            }
        }
        if (metricsToWrite.length) {
            this.#writeMetrics(new Metrics(metricsToWrite, this.#clock));
        }
    }
}
