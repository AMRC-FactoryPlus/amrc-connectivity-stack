#!/usr/bin/env node

/*
 * ACS Gateway Depot
 * Main entry point.
 * Copyright 2026 University of Sheffield AMRC
 */

import path     from "path";
import url      from "url";

import { RxClient }     from "@amrc-factoryplus/rx-client";
import { WebAPI }       from "@amrc-factoryplus/service-api";

import { Clusters }         from "../lib/clusters.js";
import { Service }          from "../lib/constants.js";
import { Depot, server_list } from "../lib/depot.js";
import { GIT_VERSION }      from "../lib/git-version.js";
import { Mirror }           from "../lib/mirror.js";
import { Payload }          from "../lib/payload.js";
import { PUBLIC, routes }   from "../lib/routes.js";
import { Stick }            from "../lib/stick.js";
import { Store }            from "../lib/store.js";

const { env } = process;
const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

console.log("Running Gateway Depot revision %s", GIT_VERSION);

const fplus = await new RxClient({ env }).init();

const payload = new Payload({
    fplus,
    gateway_dir:    env.GATEWAY_DIR ?? path.join(root, "gateway"),
    k3s_dir:        env.K3S_DIR ?? path.join(root, "k3s"),
}).init();

const public_url = env.PUBLIC_URL.replace(/\/+$/, "");

/* The depot stick. A Job the Helm chart runs builds it in STICK_DIR. */
const stick = new Stick({
    fplus, public_url,
    dir:            env.STICK_DIR,
    gateway_dir:    payload.gateway_dir,
    versions:       payload.versions,
    ca_file:        env.GATEWAY_CA_FILE,
    boot_url:       env.BOOT_URL,
});

/* The Ubuntu packages the stick leaves out, from the same volume. */
const mirror = new Mirror({ fplus, dir: env.STICK_DIR });

const store = await new Store({ fplus }).init();
const clusters = new Clusters({ fplus });

const depot = new Depot({
    fplus, store, clusters, payload, mirror,
    /* The address gateways call us on. */
    public_url,
    has_ca:         env.GATEWAY_CA == "true",
    /* Site settings every gateway gets. */
    defaults: {
        registry_mirror:        env.REGISTRY_MIRROR ?? "",
        apt_mirror:             env.APT_MIRROR ?? "",
        apt_mirror_key:         env.APT_MIRROR_KEY ?? "",
        apt_mirror_key_sha256:  env.APT_MIRROR_KEY_SHA256 ?? "",
        apt_mirror_origin:      env.APT_MIRROR_ORIGIN ?? "",
        admin_user:             env.ADMIN_USER || "fplusadmin",
        locale:                 env.GATEWAY_LOCALE || "en_GB.UTF-8",
        keyboard:               env.GATEWAY_KEYBOARD || "gb",
        timezone:               env.GATEWAY_TIMEZONE || "Europe/London",
        ntp_servers:            server_list(env.NTP_SERVERS),
    },
}).init();

const api = await new WebAPI({
    ping: {
        version:    "1.0.0",
        service:    Service.GatewayDepot,
        software: {
            vendor:         "AMRC",
            application:    "acs-gateway-depot",
            revision:       GIT_VERSION,
        },
    },
    debug:      fplus.debug,
    realm:      env.REALM,
    hostname:   env.HOSTNAME,
    keytab:     env.SERVER_KEYTAB,
    http_port:  env.PORT,
    max_age:    env.CACHE_MAX_AGE,
    /* A cluster's sealing keys, uploaded or sent by a gateway, are a few
     * kilobytes each, and Sealed Secrets makes a new one every month. */
    body_limit: "2mb",
    public:     PUBLIC,
    /* We check the caller's permission ourselves and then act with our
     * own rights, so don't pass a caller's JWT on to other services. */
    forward_jwt:    false,
    routes:     routes({ fplus, depot, payload, stick, mirror }),
}).init();

api.run();
