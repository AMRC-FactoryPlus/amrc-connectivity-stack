/*
 * ACS service setup
 * Repair Edge Agent configs saved without a metric's preferred source
 * Copyright 2026 University of Sheffield AMRC
 *
 * A metric's preferred source is stored twice: as Preferred_* keys in
 * its device's origin map, and as preferred* keys on its tag in the
 * Edge Agent config. An Admin page loaded before the upgrade writes
 * the config with tags that lack the keys, while the origin map keeps
 * them. This step, run on every upgrade, finds each such device and
 * puts the keys on its tags, so the Edge Agent runs what the origin map
 * says. Only the preferred keys are touched. A config that needs no
 * repair is not written. See section 12 of
 * docs/design/2026-12-10-preferred-source-design.md.
 *
 * Each config is read again just before it is repaired and written
 * with If-Match, so a save in the Admin while the run works is
 * repaired as saved.
 */

import {
    ServiceError, UUIDs, config_form, device_entries, lacks_preferred_keys,
    repair_preferred_keys,
} from "@amrc-factoryplus/service-client";

const { App } = UUIDs;

/* How many times to repair a config someone else saved first. */
const ATTEMPTS = 3;

export class RepairPreferredKeys {
    constructor (opts) {
        this.cdb = opts.fplus.ConfigDB;
        this.log = opts.log ?? opts.fplus.debug.bound("preferred-source");
    }

    async run () {
        const count = { repaired: 0, unchanged: 0, failed: 0 };
        const { cdb } = this;

        const agents = await cdb.get_all_configs(App.EdgeAgentConfig);
        this.infos = await cdb.get_all_configs(App.DeviceInformation) ?? new Map();
        const cconfs = await cdb.get_all_configs(App.ConnectionConfiguration);
        const drivers = await cdb.get_all_configs(App.DriverDefinition);
        this.records = [...cconfs].map(([uuid, c]) =>
            ({ uuid, config: c, driver: drivers.get(c?.driver) }));

        for (const [agent, config] of agents) {
            if (!config || config_form(config) < 2 || !this.needs(config)) {
                count.unchanged++;
                continue;
            }
            try {
                count[await this.repair(agent)]++;
            }
            catch (e) {
                this.log("ERROR: Edge Agent %s: can't repair its preferred sources: %s", agent, e);
                count.failed++;
            }
        }
        if (count.repaired || count.failed)
            this.log("Preferred sources: %d Edge Agent configs repaired, %d failed",
                count.repaired, count.failed);
        return count;
    }

    /* The Device Information of a device entry, by its Instance_UUID. */
    info (entry) {
        const uuid = (entry?.tags ?? []).find(t => t?.Name == "Instance_UUID")?.value;
        return uuid ? this.infos.get(uuid) : undefined;
    }

    needs (config) {
        return device_entries(config).some(d => lacks_preferred_keys(d, this.info(d)));
    }

    /* Repair one agent's config. Returns the count it goes under. */
    async repair (agent) {
        for (let i = 1; ; i++) {
            const [config, etag] = await this.cdb.get_config_with_etag(
                App.EdgeAgentConfig, agent);
            if (!config || config_form(config) < 2) return "unchanged";

            const changed = [];
            for (const device of device_entries(config)) {
                const info = this.info(device);
                if (!lacks_preferred_keys(device, info)) continue;
                const tags = repair_preferred_keys(device, info,
                    { connections: this.records });
                if (tags.length) changed.push(`${device.deviceId} (${tags.join(", ")})`);
            }
            if (!changed.length) return "unchanged";
            this.log("Edge Agent %s: preferred sources put back on %s",
                agent, changed.join("; "));

            try {
                await this.cdb.put_config(App.EdgeAgentConfig, agent, config,
                    etag ? { etag } : undefined);
                return "repaired";
            }
            catch (e) {
                const stale = e instanceof ServiceError && e.status == 412;
                if (!stale || i >= ATTEMPTS) throw e;
                this.log("Edge Agent %s: config changed under us; repairing again", agent);
            }
        }
    }
}

export function repair_preferred_sources (ss) {
    return new RepairPreferredKeys({ fplus: ss.fplus }).run();
}
