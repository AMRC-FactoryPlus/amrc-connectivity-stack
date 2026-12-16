#!/usr/bin/env node
/*
 * ACS Gateway Depot
 * The depot service with Factory+ replaced by fakes, for VM tests.
 * Copyright 2026 University of Sheffield AMRC
 */

/* This runs the real depot (the gateway lifecycle, the jobs, the
 * installer settings and the gateway files) on this machine, so that
 * test/vm.sh gateways can be installed and onboarded without an ACS
 * install. Factory+ is faked: there is no login, the ConfigDB lives in
 * memory, and an edge cluster's bootstrap script does no more than put
 * a stand-in sealing key into the cluster, so that "Download sealing
 * key" has something to send.
 *
 *   K3S_DIR=<folder with k3s-arm64 or k3s-amd64> \
 *   PUBLIC_URL=http://10.0.2.2:8090 PORT=8090 node test/local-depot.js
 *
 * PUBLIC_URL is the address the VMs reach this machine on: 10.0.2.2 is
 * this machine as QEMU's user network sees it. Build the stick with the
 * same URL. Call the person routes, such as /v1/gateway, with no
 * credentials. Everything is lost when this stops.
 */

import crypto       from "node:crypto";
import path         from "node:path";
import url          from "node:url";

import express      from "express";

import { APIv1 }        from "../lib/api-v1.js";
import { Depot }        from "../lib/depot.js";
import { Payload }      from "../lib/payload.js";
import { Store }        from "../lib/store.js";

const { env } = process;
const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const port = Number(env.PORT ?? 8090);
const public_url = (env.PUBLIC_URL ?? `http://10.0.2.2:${port}`).replace(/\/+$/, "");

const debug = {
    bound: name => (fmt, ...args) =>
        console.log(`${new Date().toISOString()} ${name}: ${fmt}`, ...args),
};

class MemoryConfigDB {
    constructor () { this.configs = new Map(); }
    async list_configs (app) {
        return [...this.configs.keys()]
            .filter(k => k.startsWith(`${app}/`)).map(k => k.split("/")[1]);
    }
    async get_config (app, obj) { return this.configs.get(`${app}/${obj}`); }
    async put_config (app, obj, json) {
        this.configs.set(`${app}/${obj}`, structuredClone(json));
    }
    async delete_config (app, obj) { this.configs.delete(`${app}/${obj}`); }
    async create_object () { return crypto.randomUUID(); }
    async delete_object () {}
}

/* The Cluster Manager. A cluster lists the hostnames of the gateways
 * that onboarded into it, since nothing real reports them. */
class LocalClusters {
    constructor () { this.clusters = new Map(); }
    async list () {
        return [...this.clusters].map(([uuid, c]) =>
            ({ uuid, name: c.name, reported: true, hosts: [] }));
    }
    async hosts_of (uuid) {
        const c = this.clusters.get(uuid);
        return c ? { uuid, name: c.name, hosts: [] } : null;
    }
    async create (name) {
        const uuid = crypto.randomUUID();
        this.clusters.set(uuid, { name });
        return { uuid, name };
    }
    async enrol () {
        return { token: "local", bootstrap: `${public_url}/bootstrap.sh` };
    }
    async unenrol () {}
}

/* What a cluster's bootstrap does here: one stand-in sealing key. Not
 * a real key; the depot only checks its shape. */
const BOOTSTRAP = `#!/bin/sh
set -e
k3s kubectl create namespace sealed-secrets --dry-run=client -o yaml | k3s kubectl apply -f -
k3s kubectl -n sealed-secrets create secret generic sealed-secrets-keytest \\
    --from-literal=tls.crt="$(printf -- '-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----\\n')" \\
    --from-literal=tls.key="$(printf -- '-----BEGIN PRIVATE KEY-----\\nTEST\\n-----END PRIVATE KEY-----\\n')" \\
    --dry-run=client -o yaml | k3s kubectl apply -f -
k3s kubectl -n sealed-secrets label secret sealed-secrets-keytest --overwrite \\
    sealedsecrets.bitnami.com/sealed-secrets-key=active
echo "local-depot: bootstrap done"
`;

const fplus = {
    debug,
    ConfigDB:   new MemoryConfigDB(),
    Auth:       { check_acl: async () => true },
};

const payload = new Payload({
    fplus,
    gateway_dir:    path.join(root, "gateway"),
    k3s_dir:        env.K3S_DIR ?? path.join(root, "k3s"),
}).init();
const store = await new Store({ fplus }).init();
const depot = new Depot({
    fplus, store, payload, public_url,
    clusters:   new LocalClusters(),
    has_ca:     false,
    defaults:   {
        registry_mirror: "", apt_mirror: "", apt_mirror_key: "",
        apt_mirror_key_sha256: "", apt_mirror_origin: "",
        admin_user: "fplus", locale: "en_GB.UTF-8", keyboard: "gb",
        timezone: "Europe/London", ntp_servers: [],
    },
}).init();

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use((req, res, next) => { req.auth = "local"; next(); });
app.get("/bootstrap.sh", (req, res) => res.type("text/plain").send(BOOTSTRAP));
app.use("/v1", new APIv1({ fplus, depot, payload, stick: null, mirror: null }).routes);
app.use((err, req, res, next) => {
    console.log("Error: %s", err.stack);
    res.status(500).json({ error: err.message });
});
app.listen(port, () => console.log("Local depot on port %s, as %s", port, public_url));
