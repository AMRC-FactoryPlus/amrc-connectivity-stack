/*
 * ACS Admin
 * Visualiser: builds the graph of Sparkplug groups, nodes and devices
 * from the live MQTT traffic. Ported from acs-visualiser.
 * Copyright 2026 University of Sheffield AMRC
 */

import mitt from "mitt";
import { SpB, Topic } from "@amrc-factoryplus/service-client";

const FactoryPlus = "11ad7b32-1d32-4c4a-b0c9-fa049208939a";
const RETRY_DELAY = 30000;

export default class SparkplugGraph {
    constructor (opts) {
        const events = mitt();
        this.on = events.on;
        this.off = events.off;
        this.emit = (type, ...args) => events.emit(type, args);

        this.fplus = opts.fplus;
        this.graph = opts.graph;

        this.known = new Map();

        this.utf8decoder = new TextDecoder();
    }

    static graph (name) {
        return {
            name,
            online: true,
        };
    }

    async run () {
        const mqtt = await this.fplus.MQTT.mqtt_client();
        /* Stopped while the client was connecting. */
        if (this.stopped) {
            mqtt.end();
            return;
        }
        this.mqtt = mqtt;

        mqtt.on("connect", () => console.log("MQTT connected"));
        mqtt.on("error", e => console.log(`MQTT error: ${e}`));
        mqtt.on("message", this.on_message.bind(this));

        mqtt.subscribe("spBv1.0/#");

        this.expiry_timer = setInterval(() => this.on_expiry(), 3000);
    }

    stop () {
        clearInterval(this.expiry_timer);
        this.stopped = true;
        if (!this.mqtt) return;
        return new Promise((resolve, reject) => {
            this.mqtt.on("end", resolve);
            this.mqtt.end();
        });
    }

    on_message (topicstr, message) {
        const topic = Topic.parse(topicstr);
        if (!topic) {
            console.log(`Bad MQTT topic ${topic}`);
            return;
        }

        const { address, type: kind } = topic;
        const { group, node, device } = address;

        const parts = [...group.split("-"), ...node.split("-")];
        if (device != undefined) parts.push(device);
        
        const graph = this.add_to_graph(parts);
        if (kind == "BIRTH" || kind == "DATA") {
            /* A Node whose Devices are publishing has been seen, even
             * if it hasn't published itself; otherwise an NCMD would
             * expire it and take its Devices with it. Likewise it
             * mustn't fade as idle while its Devices are active. */
            const now = Date.now();
            for (let g = graph; g; g = g.parent) {
                g.online = true;
                g.seen_data = true;
                g.last_data = now;
                delete g.expires;
            }
        }
        if (kind == "DEATH") {
            graph.online = false;
            graph.children?.forEach(c => c.online = false);
        }
        if (kind == "BIRTH") {
            this.check_for_schema(message, graph);
        }
        if (kind == "DATA") {
            this.check_directory(address, graph);
        }
        if (kind == "CMD" && !graph.seen_data) {
            graph.expires = Date.now() + 20*1000;
        }
        else {
            graph.seen_data = true;
            delete graph.expires;
        }
        if (kind == "CMD") {
            const sender = this.find_sender(message);
            const from_parts = [...parts, sender];
            const cmd_from = this.add_to_graph(from_parts);
            cmd_from.expires = Date.now() + 7.5*1000;
            cmd_from.is_cmd = true;
            this.emit("packet", cmd_from.path, kind, true);
        }
        else {
            this.emit("packet", graph.path, kind, false);
        }
    }

    add_to_graph (parts) {
        const path = parts.join("/");

        if (this.known.has(path))
            return this.known.get(path);

        let node = this.graph;

        for (const p of parts) {
            const children = node.children ??= [];
            let next = children.find(c => c.name == p);
            if (!next) {
                next = { parent: node, name: p, online: false };
                children.push(next);
            }
            node = next;
        }
        node.path = path;
        this.known.set(path, node);

        this.emit("graph");
        return node;
    }

    check_for_schema (message, node) {
        node.seen_birth = true;

        /* Decoding a BIRTH payload is expensive, and the schema is
         * not expected to change across rebirths. */
        if (node.schema) return;

        const payload = SpB.decodePayload(message);
        if (payload.uuid != FactoryPlus)
            return;

        const schema = payload.metrics
            .find(m => m.name == "Schema_UUID")
            ?.value;

        //console.log("Found schema %s for %s", schema, node.name);
        node.schema = schema;
        this.emit("schema", schema);
    }

    find_sender (message) {
        const payload = SpB.decodePayload(message);
        if (payload.uuid != FactoryPlus)
            return '';
        const decoded = this.utf8decoder.decode(payload.body);
        const node_name = decoded.split(':')
        return node_name[1];
    }

    async check_directory (address, node) {
        if (node.seen_birth || node.checked_directory)
            return;
        node.checked_directory = true;

        let schema;
        try {
            schema = await this.lookup_schema(address);
        }
        catch (e) {
            /* Don't leave the node marked as checked, or it never gets
             * a schema on this screen. Retry after a delay rather than
             * on every DATA. */
            console.log(`Directory lookup for ${address} failed: ${e}`);
            setTimeout(() => node.checked_directory = false, RETRY_DELAY);
            return;
        }

        if (!schema) return;
        if (node.seen_birth) return;

        node.schema = schema;
        this.emit("schema", node.schema);
    }

    async lookup_schema (address) {
        const dir = this.fplus.Directory;

        const [st, rv] = await dir.fetch(`v1/address/${address}`);
        if (st == 404) return;
        if (st != 200)
            throw new Error(`address lookup returned ${st}`);
        const info = await dir.get_device_info(rv.uuid);
        return info?.top_schema;
    }

    on_expiry () {
        const now = Date.now();
        const changed = [false];
        this.check_expiry(now, this.graph, changed);
        if (changed[0])
            this.emit("graph");
    }

    check_expiry (now, node, changed) {
        if (!node.children) return;
        node.children = node.children.filter(kid => {
            this.check_expiry(now, kid, changed);
            if (!kid.expires || kid.expires > now)
                return true;
            changed[0] = true;
            this.forget(kid);
            return false;
        });
        if (!node.children.length && !node.seen_data)
            node.expires = now;
    }

    /* Drop a removed node and everything under it from the cache.
     * Dropping only the node itself would leave its descendants cached
     * but detached from the graph, so they would never be drawn again. */
    forget (node) {
        if (node.path)
            this.known.delete(node.path);
        node.children?.forEach(c => this.forget(c));
    }
}

