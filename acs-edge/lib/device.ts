/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import { log } from "./helpers/log.js";
import { inside_deadband } from "./helpers/deadband.js";
import { SparkplugNode } from "./sparkplugNode.js";
import {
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
    readMetrics(metrics: Metrics, payloadFormat?: string, delimiter?: string) {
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
    async startSubscription(metrics: Metrics, payloadFormat: serialisationType, delimiter: string, interval: number, deviceId: string, subscriptionStartCallback: Function) {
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
    #devConn: DeviceConnection                      // The associated device connection to this device
    _name: string                                   // The name of this device
    _metrics: Metrics                               // The metrics of this device
    _defaultMetrics: sparkplugMetric[]              // The default metrics common to all devices
    #isAlive: boolean                               // Whether this device is alive or not
    _isConnected: boolean                               // Whether this device is ready to publish or not
    #pollInterval: number                           // Poll interval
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

    constructor(spClient: SparkplugNode, devConn: DeviceConnection, options: deviceOptions,
        clock: Clock = system_clock)
    {
        this.#clock = clock;
        // Get sparkplug and device connections
        this.#spClient = spClient;
        this.#devConn = devConn;
        this._payloadFormat = options.payloadFormat;
        this._delimiter = "delimiter" in options ? options.delimiter || "" : "";
        // Set device name
        this._name = options.deviceId;
        this.#pollInterval = options.pollInt;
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
        this._metrics.add(options.metrics);
        // Flag to keep track of device online status
        this.#isAlive = false;

        // Flag for device to indicate when it is ready to publish DBIRTH and start DDATA publishing
        this._isConnected = false;

        // Create watchdog timer which, if allowed to elapse, will set the device as offline
        // This watchdog is kicked by several read/write functions below
        //this.#deathTimer = setTimeout(() => {
        //    this.#publishDDeath();
        //}, 10000);

        //What to do when the device is ready
        //We Just need to sub to metric changes
        this.#readyTimer = this.#clock.set_interval(() => {
            // Keep checking if the device is ready
            // If so...
            if (this._isConnected) {
                // Stop checking if device is ready
                this.#stopReadyTimer();
                this.#subscribeToMetricChanges();
            }
        }, 100);

    }

    _handleData(obj: { [p: string]: any }, parseVals: boolean, group?: DataGroup) {
        // Array to keep track of values that changed
        let changedMetrics: sparkplugMetric[] = [];
        // A metric with no path reads the whole payload, which only makes
        // sense for a message carrying one address. A group is many such
        // messages, so each of its addresses counts as one. Counted once
        // here, not per metric: a group can hold thousands of addresses.
        const alone = group !== undefined || Object.keys(obj).length == 1;
        // Iterate through each key in obj
        for (let addr in obj) {
            try {
                // Every metric read from this address, whatever its path
                const indices = this._metrics.getPathsForAddr(addr)
                    .flatMap(path => this._metrics.getIndicesByAddrPath(addr, path));
                // Decode the payload at most once, for every metric on it
                const decoded = new DecodedPayload(obj[addr]);
                // JSON (Batched) reads a JSON object exactly as plain JSON
                // does, so one device can take topics that carry single
                // objects and topics that carry arrays of items. Anything
                // else that is not an array (null, a number, a string, a
                // boolean) is neither, so it is logged and dropped as it
                // always was, as is a payload that is not valid JSON.
                let format = this._payloadFormat;
                if (parseVals && format === serialisationType.JSONBatched && indices.length) {
                    const { value, err } = decoded.json_result();
                    if (!err && typeof value === "object" && value !== null
                        && !Array.isArray(value))
                        format = serialisationType.JSON;
                }
                // Iterate through each metric
                indices.forEach((index) => {
                    const metric = this._metrics.array[index];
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
                                    return;
                                }

                                // Process the batched payload
                                const batchResults = processJSONBatchedPayload(payload, metric);

                                // Create a metric for each item in the batch
                                batchResults.forEach(result => {
                                    const { value, timestamp, timestampNs } = result;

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
                                        this._delimiter
                                    ) : obj[addr];
                                }
                                catch (e) {
                                    if (!(e instanceof MetricValueError)) throw e;
                                    this.#metricFailed(addr, metric.name, e.message);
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
                                    newVal = null;
                                }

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
                                        this._delimiter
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
            }
        }
        // If any metrics have changed
        if (changedMetrics.length) {
            // Publish the changes
            this.#bufferOrPublish(changedMetrics);
        }

        // Kick the watchdog timer to prevent the device dying
        this._refreshDeathTimer();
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
     * Defines what to do when the connection is lost to the device
     */
    _deviceDisconnected() {
        log(`❌ ${this._name} disconnected`);
        this.#publishDDeath();
        this._isConnected = false;
    }

    /**
     * Defines what to do when the connection is made to the device
     */
    _deviceConnected() {
        this._isConnected = true;
        log(`✅ ${this._name} connected`);
        this._publishDBirth();
    }

    /**
     *  Read metrics from device connection
     */
    #readMetricsOnce() {
        // Request tag read from device connection
        this.#devConn.readMetrics(this._metrics, this._payloadFormat, this._delimiter);
    }

    /**
     * Start Subscription for tag value changes
     */
    #subscribeToMetricChanges() {

        // Get the polling interval time from config
        /* XXX bmz: The Manager only configures a single polling
         * interval per connection, so we could run a single poll loop
         * over all devices. However instead each device runs its own
         * poll loop. */
        // Request subscription from device connection and save interval handle
        this.#devConn.startSubscription(this._metrics,
            this._payloadFormat,
            this._delimiter,
            this.#pollInterval,
            this._name,
            () => {
                log(`Started subscription to metrics changes for ${this._name} with ${this.#pollInterval} ms interval.`);
            }
        );
        if (this.#pubInterval) {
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
        // Stop subscription for this devices interval handle
        this.#devConn.stopSubscription(this._name, () => {
            log(`Stopped metric change subscription for ${this._name}`);
            if (this.#pubTimer) {
                this.#clock.clear_interval(this.#pubTimer);
                this.#pubTimer = null;
                this.#publishBuffer();
            }
        });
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
     * Request tag values to be written to device using device connection
     * @param {sparkplugMetric[]} metrics Array of tag objects to write
     */
    #writeMetrics(metrics: Metrics) {
        // Write metrics to physical device
        this.#devConn.writeMetrics(metrics, (err: Error, written?: sparkplugMetric[]) => {
            /* A connection that waits for the driver to confirm each
             * write says which metrics were written. */
            if (written)
                return this.#reportWritten(err, written);
            if (!err) {
                metrics.array.forEach((metric, i) => {
                    if (typeof metric.name !== "undefined") {
                        // Update metric value
                        this._metrics.setValueByName(metric.name, metric.value);
                        metrics.array[i] = this._metrics.getByName(metric.name);
                    }
                })
                // Publish new metric value
                this._publishDData(metrics.array);
                log(`Metric values written to ${this._name}`);
                // Kick watchdog
                this._refreshDeathTimer();
            } else {
                console.log(err);
            }
        }, this._payloadFormat);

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

        const metrics = named.map(m => {
            this._metrics.setValueByName(m.name!, m.value);
            return this._metrics.getByName(m.name!);
        });
        this._publishDData(metrics);
        log(`Metric values written to ${this._name}`);
        this._refreshDeathTimer();
    }

    /**
     * Publish Sparkplug DBIRTH certificate
     */
    _publishDBirth(readRequired = false) {
        if (this._isConnected) {
            if (readRequired) {
                this.#readMetricsOnce();
            }

            this.#spClient.publishDBirth(this._name, this._metrics.array).then(() => {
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
            // Publish DDATA
            this.#spClient.publishDData(this._name, metrics);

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
        this._stopMetricSubscription();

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
