/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

import timers from "timers/promises";

import { ServiceClient } from "@amrc-factoryplus/service-client";

import { migrate_auth_groups }  from "./auth-group.js";
import { DumpLoader }           from "./dumps.js";
import { fixups }               from "./fixups.js";
import { migrate_isa95_placement } from "./isa95-placement.js";
import { migrate_eng_units }    from "./eng-units.js";
import { setup_git_repos }      from "./git-repos.js";
import { setup_local_uuids }    from "./local-uuids.js";
import {migrate_edge_agent_config} from "./manager-devices.js";
import { write_mqtt_acl_fingerprint } from "./mqtt-acl.js";
import {migrate_deployment_charts} from "./deployment-charts.js";
import { setup_openid }         from "./openid.js";
import { migrate_split_drivers } from "./split-drivers.js";
import { check_retired_drivers } from "./retired-drivers.js";
import { migrate_config_form } from "./config-form.js";
import { repair_preferred_sources } from "./preferred-source.js";
import { setup_grafana_permissions } from "./grafana-permissions.js";

export class ServiceSetup {
    constructor (opts) {
        this.config = JSON.parse(opts.env.SS_CONFIG);
        this.acs_config = JSON.parse(opts.env.ACS_CONFIG);
        this.checkouts = opts.env.GIT_CHECKOUTS;

        this.fplus = new ServiceClient({ env: opts.env });
        this.log = this.fplus.debug.bound("setup");
        this.dumps = new DumpLoader({
            fplus:      this.fplus,
            acs_config: this.acs_config,
            dumps:      ["dumps", opts.env.EXTRA_DUMPS],
            log:        this.fplus.debug.bound("dump"),
        });

        this.log("Service setup config: %o", this.config);
        this.log("ACS config: %o", this.acs_config);
    }

    async init () {
        const { fplus } = this;

        await fplus.init();

        return this;
    }

    async wait_for (service, version) {
        this.log("Waiting for %s (%s)", service.service, version);
        while (!await service.version_satisfies(version)) {
            this.log("Service not ready, waiting 3s");
            await timers.setTimeout(3000);
        }
        this.log("Service %s ready", service.service);
    }

    async run () {
        const { fplus } = this;

        await this.wait_for(fplus.Directory, "1.1.0");

        this.log("Loading early dumps");
        await this.dumps.load_dumps(true);

        await this.wait_for(fplus.Auth, "2.0.0");
        await this.wait_for(fplus.ConfigDB, "2.0.0");

        this.log("Creating local UUIDs");
        const local = await setup_local_uuids(this);
        this.dumps.set_local_uuids(local);

        this.log("Running fixups");
        await fixups(this, local);

        this.log("Loading service dump files");
        await this.dumps.load_dumps(false);

        this.log("Creating shared git repositories");
        await setup_git_repos(this, local);

        this.log("Migrating managed edge agent config");
        await migrate_edge_agent_config(this);

        this.log("Migrating legacy Auth groups");
        await migrate_auth_groups(this);

        this.log("Migrating Edge Deployment charts");
        await migrate_deployment_charts(this);

        this.log("Placing devices in the ISA-95 vocabulary");
        await migrate_isa95_placement(this);

        this.log("Seeding the engineering unit vocabulary");
        await migrate_eng_units(this);

        if (process.env.OPENID_URL) {
            this.log("Seeding Grafana role groups in F+");
            await setup_grafana_permissions(this);

            this.log("Configuring OpenID realm");
            await setup_openid(this);
        }

        this.log("Finished setup");
    }

    /* The split-driver move, run as its own step (SS_STEP=split-drivers)
     * in an init container after edge-helm-charts. It rewrites Edge
     * Agent connections for this release's split driver images, so it
     * must only run once this release's edge charts are published: init
     * containers run in order, each only after the last succeeded. */
    async run_split_drivers () {
        const { fplus } = this;
        await this.wait_for(fplus.ConfigDB, "2.0.0");

        this.log("Moving connections from built-in to split drivers");
        await migrate_split_drivers(this);

        this.log("Checking for connections on removed drivers");
        await check_retired_drivers(this);

        /* Last: an Edge Agent of the earlier release reads no devices
         * from form 2, so this waits for this release's edge charts
         * as the move above does. */
        this.log("Converting Edge Agent configs to form 2");
        await migrate_config_form(this);

        /* Needs form 2, so after the conversion. */
        this.log("Repairing Edge Agent configs saved without preferred sources");
        await repair_preferred_sources(this);

        this.log("Finished the split-driver move");
    }

    /* The broker permission fingerprint, run as its own step
     * (SS_STEP=mqtt-acl) in the Job's last init container, after every
     * step that can change permissions. The restart-mqtt container
     * reads the file to decide whether the broker needs a restart. */
    async run_mqtt_acl (file) {
        const { fplus } = this;
        await this.wait_for(fplus.Auth, "2.0.0");
        await this.wait_for(fplus.ConfigDB, "2.0.0");

        await write_mqtt_acl_fingerprint(this, file);
    }
}
