/*
 * ACS service setup
 * Convert every Edge Agent config to form 2
 * Copyright 2026 University of Sheffield AMRC
 *
 * Form 1 of the Edge Agent config nests each device under its one
 * connection in `deviceConnections`. Form 2 (`version: 2`) lists
 * `connections` and `devices` side by side, so a device can read
 * through several connections. This step converts each stored config
 * that is still in form 1, with `to_form_2` from the service client,
 * and sets `polled` on each connection from its driver's DriverDef.
 * A config already in form 2 is left alone, so a second run does
 * nothing. There is no conversion back.
 *
 * It runs last in the split-drivers init container, after the
 * connections are registered and moved to their split drivers, so only
 * once this release's edge charts are published. An Edge Agent of the
 * earlier release reads no devices from form 2, so every device stops
 * publishing from the conversion until its Edge Agent runs this
 * release. See section 10 of
 * docs/design/2026-12-01-multiple-connections-design.md.
 *
 * `serviceSetup.config.configForm` in the chart values takes:
 *
 *  - `hold: true`: convert nothing, with an ERROR line on every run
 *    counting the configs left in form 1. For a site whose Edge Agents
 *    can't be upgraded yet. The next run without it converts them.
 *  - `dryRun: true`: log what would change and write nothing.
 *
 * A config is left in form 1, with an ERROR line, when one of its
 * connections has no UUID or no ConnectionConfiguration: the step that
 * registers connections gives every entry both, so this is a config
 * written by hand. Its Edge Agent converts it in memory and runs it.
 *
 * Each config is read again just before it is converted and written
 * with If-Match, so a save in the Admin while the run works is
 * converted as saved.
 */

import {
    ServiceError, UUIDs, config_form, to_form_2,
} from "@amrc-factoryplus/service-client";

const { App } = UUIDs;

/* How many times to convert a config someone else saved first. */
const ATTEMPTS = 3;

export class ConvertConfigForm {
    constructor (opts) {
        this.cdb = opts.fplus.ConfigDB;
        this.log = opts.log ?? opts.fplus.debug.bound("config-form");

        const settings = opts.settings ?? {};
        this.hold = settings.hold === true || settings.hold === "hold";
        this.dry_run = !!settings.dryRun;
    }

    async run () {
        const count = { converted: 0, unchanged: 0, held: 0, problems: 0, failed: 0 };
        const { cdb } = this;

        const agents = await cdb.get_all_configs(App.EdgeAgentConfig);
        const old = [...agents].filter(([, c]) => c && config_form(c) < 2);
        count.unchanged = agents.size - old.length;

        if (this.hold) {
            count.held = old.length;
            if (old.length)
                this.log("ERROR: serviceSetup.config.configForm.hold is set, so %d "
                    + "Edge Agent configs stay in form 1. Edge Agents of this release "
                    + "convert them in memory, but a device can't have a second "
                    + "connection until its config is converted. The next run "
                    + "without the setting converts them.", old.length);
            return count;
        }
        if (this.dry_run)
            this.log("Dry run: logging what would change, writing nothing.");

        this.cconfs = await cdb.get_all_configs(App.ConnectionConfiguration);
        this.drivers = await cdb.get_all_configs(App.DriverDefinition);

        for (const [agent] of old) {
            try {
                count[await this.convert(agent)]++;
            }
            catch (e) {
                this.log("ERROR: Edge Agent %s: can't convert its config: %s", agent, e);
                count.failed++;
            }
        }

        this.log("Config form: %d Edge Agent configs %s, %d already form 2, "
            + "%d left in form 1 with problems, %d failed",
            count.converted, this.dry_run ? "would be converted" : "converted",
            count.unchanged, count.problems, count.failed);
        return count;
    }

    /* Whether a connection's driver is polled, from its DriverDef. A
     * connection or driver this can't find gives undefined, and its
     * entry gets no `polled`. */
    polled (entry) {
        const driver = this.cconfs.get(entry?.uuid)?.driver;
        const def = this.drivers.get(driver);
        if (!def) return;
        return def.polled === true;
    }

    /* Convert one agent's config. Returns the count it goes under. */
    async convert (agent) {
        for (let i = 1; ; i++) {
            const [config, etag] = await this.cdb.get_config_with_etag(
                App.EdgeAgentConfig, agent);
            if (!config || config_form(config) >= 2) return "unchanged";

            const out = to_form_2(config, {
                polled: e => this.polled(e),
                known:  uuid => this.cconfs.has(uuid),
            });
            const said = out.problems.map(p => p.message).join("; ");
            if (!out.converted) {
                this.log("ERROR: Edge Agent %s: config left in form 1: %s. Its Edge "
                    + "Agent converts it in memory and runs it, but nothing in it can "
                    + "be given a second connection until it is fixed and converted.",
                    agent, said);
                return "problems";
            }
            if (said)
                this.log("Edge Agent %s: %s", agent, said);
            this.log("Edge Agent %s: config %s to form 2: %d connections, %d devices",
                agent, this.dry_run ? "would be converted" : "converted",
                out.config.connections.length, out.config.devices.length);
            if (this.dry_run) return "converted";

            try {
                await this.cdb.put_config(App.EdgeAgentConfig, agent, out.config,
                    etag ? { etag } : undefined);
                return "converted";
            }
            catch (e) {
                const stale = e instanceof ServiceError && e.status == 412;
                if (!stale || i >= ATTEMPTS) throw e;
                this.log("Edge Agent %s: config changed under us; converting again", agent);
            }
        }
    }
}

export function migrate_config_form (ss) {
    return new ConvertConfigForm({
        fplus:      ss.fplus,
        settings:   ss.config?.configForm,
    }).run();
}
