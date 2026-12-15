/*
 * ACS Cluster Manager
 * Tests that the bootstrap script installs the edge cluster chart
 * before the self-link Kustomization
 * Copyright 2026 University of Sheffield
 */

import { after, afterEach, before, describe, test } from "node:test";
import assert           from "node:assert/strict";
import child_process    from "node:child_process";
import fs_p             from "node:fs/promises";
import os               from "node:os";
import path             from "node:path";
import url              from "node:url";

import Template from "json-templates";
import yaml     from "yaml";

import { Checkout }     from "../lib/checkout.js";
import { Clusters }     from "../lib/clusters.js";

const DUMP = url.fileURLToPath(new URL(
    "../../acs-service-setup/dumps/clusters.yaml", import.meta.url));

const debug = { bound: () => () => {} };

/* The bootstrap script template service-setup loads into ConfigDB. */
async function bootstrap_template () {
    const docs = yaml.parseAllDocuments(await fs_p.readFile(DUMP, "utf-8"));
    const conf = docs.map(d => d.toJS())
        .find(d => d.configs)
        .configs["Clusters.App.Bootstrap"]["Clusters.App.Bootstrap"];
    return Template(conf);
}

/* A kubectl that records its arguments and answers as a new K3s
 * cluster would: no Flux, no namespace, and a join which succeeds. */
const KUBECTL = `#!/bin/sh
echo "$*" >>"$KUBECTL_LOG"
case "$*" in
    *helm-controller*|*namespace/*) exit 1 ;;
    *jsonpath=\\{.status.phase\\}*) echo Succeeded ;;
esac
exit 0
`;

let tmp, clone;

before(async () => {
    tmp = await fs_p.mkdtemp(path.join(os.tmpdir(), "cm-bootstrap-"));
    await fs_p.mkdir(path.join(tmp, "bin"));
    await fs_p.writeFile(path.join(tmp, "bin", "kubectl"), KUBECTL, { mode: 0o755 });
    /* The script polls the join Pod with sleep; don't wait for real. */
    await fs_p.writeFile(path.join(tmp, "bin", "sleep"), "#!/bin/sh\n", { mode: 0o755 });
    clone = Checkout.clone;
});

afterEach(() => { Checkout.clone = clone; });

after(() => fs_p.rm(tmp, { recursive: true, force: true }));

/* A Clusters whose cluster repo holds `repo`, a map of file name to
 * content under edo/cluster. */
async function clusters_with (repo) {
    const disposed = [];
    Checkout.clone = async ({ uuid }) => ({
        read_file: async (...p) => {
            assert.equal(p.slice(0, 2).join("/"), "edo/cluster");
            return repo[p[2]];
        },
        dispose: async () => disposed.push(uuid),
    });

    const cl = new Clusters({ fplus: { debug, ConfigDB: {} } });
    cl.template = { bootstrap: await bootstrap_template() };
    cl.cluster_status = async () => ({
        ready:      true,
        spec:       { name: "cell", namespace: "fplus-edge" },
        self_link:  "kind: Kustomization\n",
    });
    cl.flux_system = async () => "kind: FluxInstall\n";
    return { cl, disposed };
}

/* Run a bootstrap script with our kubectl. Returns the kubectl calls
 * and the files each `apply -f` was given. */
async function run (script) {
    const dir = await fs_p.mkdtemp(path.join(tmp, "run-"));
    const log = path.join(dir, "kubectl.log");
    const file = path.join(dir, "bootstrap");
    /* Save each applied file before the wrapper deletes them. */
    await fs_p.writeFile(file, script.replace(
        /^\. \.\/bootstrap\.sh$/m,
        `. ./bootstrap.sh\ncp *.yaml "${dir}/"`));

    const res = child_process.spawnSync("/bin/sh", [file], {
        env: {
            PATH:           `${tmp}/bin:/usr/bin:/bin`,
            ACS_ENROL_TOKEN: "token",
            KUBECTL_LOG:    log,
        },
        encoding: "utf-8",
    });
    assert.equal(res.status, 0, res.stderr);
    const calls = (await fs_p.readFile(log, "utf-8")).trim().split("\n");
    const read = f => fs_p.readFile(path.join(dir, f), "utf-8");
    return { calls, read };
}

describe("bootstrapping an edge cluster", () => {
    test("the edge cluster chart is applied before self-link", async () => {
        const { cl, disposed } = await clusters_with({
            "helm-charts.yaml":     "kind: GitRepository\n",
            "edge-cluster.yaml":    "kind: HelmRelease\n",
        });
        const { calls, read } = await run(await cl.bootstrap("c1"));
        assert.deepEqual(disposed, ["c1"]);

        const applied = calls.filter(c => c.startsWith("apply"));
        assert.deepEqual(applied, [
            "apply -f flux-system.yaml",
            "apply -f edge-cluster.yaml",
            "apply -f self-link.yaml",
        ]);

        const crds = calls.findIndex(c => c.startsWith("wait --for condition=Established"));
        assert.ok(crds >= 0 && crds < calls.indexOf("apply -f edge-cluster.yaml"),
            "waits for the Flux CRDs before applying the HelmRelease");
        assert.match(calls[crds], /helmreleases\.helm\.toolkit\.fluxcd\.io/);

        const chart = yaml.parseAllDocuments(await read("edge-cluster.yaml"))
            .map(d => d.toJS()?.kind);
        assert.deepEqual(chart, ["GitRepository", "HelmRelease"]);
    });

    test("a repo without the chart manifests goes straight to self-link", async () => {
        const { cl } = await clusters_with({});
        const { calls } = await run(await cl.bootstrap("c2"));

        assert.deepEqual(calls.filter(c => c.startsWith("apply")), [
            "apply -f flux-system.yaml",
            "apply -f self-link.yaml",
        ]);
        assert.ok(!calls.some(c => c.includes("condition=Established")));
    });
});
