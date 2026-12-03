/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Sync Op
 * Tests for the k3s upgrade image pull test
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import { describe, test } from "node:test";

import { PullTest, pod_result, pull_pod } from "../lib/pull-test.js";
import { ClusterStatus } from "../lib/status.js";
import { Edge }         from "../lib/uuids.js";

const IMG = "rancher/k3s-upgrade:v1.33.13-k3s2";
const KUBECTL = "docker.io/rancher/kubectl:v1.30.3";

const container = (image, state) => ({ image, state });

describe("pull_pod", () => {
    const pod = pull_pod({ host: "gw", version: "v1.33.13+k3s2",
        images: [IMG, KUBECTL], namespace: "system-upgrade" });

    test("runs on the host, whatever its taints", () => {
        assert.equal(pod.spec.nodeName, "gw");
        assert.deepEqual(pod.spec.tolerations, [{ operator: "Exists" }]);
        assert.equal(pod.spec.restartPolicy, "Never");
    });

    test("pulls each image if it isn't there", () => {
        assert.deepEqual(pod.spec.containers.map(c => c.image), [IMG, KUBECTL]);
        assert.ok(pod.spec.containers.every(c => c.imagePullPolicy == "IfNotPresent"));
    });

    test("has a stable, valid name per host and version", () => {
        const again = pull_pod({ host: "gw", version: "v1.33.13+k3s2",
            images: [IMG], namespace: "x" });
        const other = pull_pod({ host: "gw2", version: "v1.33.13+k3s2",
            images: [IMG], namespace: "x" });
        assert.equal(pod.metadata.name, again.metadata.name);
        assert.notEqual(pod.metadata.name, other.metadata.name);
        assert.match(pod.metadata.name, /^[a-z0-9-]{1,63}$/);
    });
});

describe("pod_result", () => {
    const pod = statuses => ({
        spec: { containers: statuses.map(() => ({})) },
        status: { phase: "Pending", containerStatuses: statuses },
    });

    test("is pending until every container has a status", () => {
        assert.equal(pod_result({ spec: { containers: [{}] }, status: {} }).state,
            "pending");
        assert.equal(pod_result(null).state, "pending");
    });

    test("is pending while pulling", () => {
        const r = pod_result(pod([container(IMG,
            { waiting: { reason: "ContainerCreating" } })]));
        assert.equal(r.state, "pending");
    });

    test("is ok once every image got past pulling", () => {
        /* The command doesn't exist, so the container fails to start. */
        const r = pod_result(pod([
            container(IMG, { terminated: { reason: "StartError", exitCode: 128 } }),
            container(KUBECTL, { waiting: { reason: "RunContainerError" } }),
        ]));
        assert.deepEqual(r, { state: "ok" });
    });

    test("names the image a pull error is for", () => {
        const r = pod_result(pod([
            container(IMG, { terminated: { reason: "StartError" } }),
            container(KUBECTL, { waiting: { reason: "ImagePullBackOff",
                message: "Back-off pulling image" } }),
        ]));
        assert.equal(r.state, "pending");
        assert.ok(r.pull_error);
        assert.match(r.reason, /kubectl.*Back-off/);
    });
});

/* A fake Kubernetes API whose pods end up in `outcome(host)`. */
function fake_core (outcome) {
    const pods = new Map();
    const calls = [];
    return {
        calls, pods,
        createNamespacedPod: async ({ body }) => {
            calls.push(["create", body.metadata.name, body.spec.nodeName]);
            pods.set(body.metadata.name, body);
        },
        readNamespacedPod: async ({ name }) => {
            const p = pods.get(name);
            return { ...p, status: { containerStatuses: p.spec.containers
                .map(c => container(c.image, outcome(p.spec.nodeName))) } };
        },
        deleteNamespacedPod: async ({ name }) => {
            calls.push(["delete", name]);
            pods.delete(name);
        },
    };
}

function pull_test (outcome) {
    const reports = [];
    const core = fake_core(outcome);
    const pt = new PullTest({
        fplus: { debug: { log: () => {} } },
        cluster: "c1", namespace: "system-upgrade", core,
        status: { patch: async d => reports.push(structuredClone(d)) },
        extra_images: [KUBECTL],
        deadline: 50, poll: 5,
    });
    return { pt, core, reports };
}

describe("PullTest", () => {
    const target = { version: "v1.33.13+k3s2", hosts: ["cp", "a"],
        images: [IMG, KUBECTL] };

    test("reports every host ok, and cleans up its pods", async () => {
        const { pt, core, reports } = pull_test(() =>
            ({ terminated: { reason: "StartError" } }));
        const r = await pt.test(target);
        assert.deepEqual(r, { cp: { state: "ok" }, a: { state: "ok" } });

        assert.equal(reports[0].pull.hosts.cp.state, "pending");
        const last = reports.at(-1).pull;
        assert.equal(last.version, "v1.33.13+k3s2");
        assert.deepEqual(last.images, [IMG, KUBECTL]);
        assert.deepEqual(last.hosts, r);
        assert.equal(core.pods.size, 0);
    });

    test("reports a host that can't pull, with the reason", async () => {
        const { pt } = pull_test(host => host == "a"
            ? { waiting: { reason: "ErrImagePull", message: "no route to host" } }
            : { terminated: { reason: "StartError" } });
        const r = await pt.test(target);
        assert.equal(r.cp.state, "ok");
        assert.equal(r.a.state, "failed");
        assert.match(r.a.reason, /no route to host/);
    });

    test("fails at once when the registry has no such image", async () => {
        let reads = 0;
        const { pt } = pull_test(() => (reads++, { waiting: { reason: "ErrImagePull",
            message: "rpc error: code = NotFound desc = failed to resolve reference" } }));
        pt.deadline = 60000;
        const r = await pt.test({ ...target, hosts: ["cp"] });
        assert.equal(r.cp.state, "failed");
        assert.match(r.cp.reason, /NotFound/);
        assert.ok(reads < 5);
    });

    test("gives up on a host that never finishes pulling", async () => {
        const { pt } = pull_test(() => ({ waiting: { reason: "ContainerCreating" } }));
        const r = await pt.test({ ...target, hosts: ["cp"] });
        assert.equal(r.cp.state, "failed");
        assert.match(r.cp.reason, /not pulled after/);
    });

    test("tests the steps the Cluster Manager is waiting on", async () => {
        const { Subject, firstValueFrom, toArray, take } = await import("rxjs");
        const states = new Subject();
        const { pt } = pull_test(() => ({}));
        pt.fplus.ConfigDB = { watch_config: (app, obj) => {
            assert.equal(app, "a36397b0-df82-49f0-8896-365cf07d1a23");
            assert.equal(obj, "c1");
            return states;
        } };
        const got = firstValueFrom(pt.targets().pipe(take(2), toArray()));
        const step = { kind: "k3s", phase: "pull", to: "v1.33.13+k3s2",
            servers: ["cp"], agents: ["a"], images: [IMG, KUBECTL] };
        states.next({ status: "stepping", step: { ...step, phase: "plans" } });
        states.next({ status: "stepping", step: { ...step, kind: "flux" } });
        states.next({ status: "stepping", step });
        states.next({ status: "stepping", step, since: "later" });
        states.next({ status: "blocked", reason: "image-pull", step });
        const [a, b] = await got;
        assert.deepEqual(a, { version: "v1.33.13+k3s2", hosts: ["cp", "a"],
            images: [IMG, KUBECTL], failed: false });
        assert.equal(b.failed, true);
    });

    test("tests the newest step once a running test finishes", async () => {
        const { Subject } = await import("rxjs");
        const states = new Subject();
        const { pt } = pull_test(() => ({}));
        pt.fplus.ConfigDB = { watch_config: () => states };
        const tested = [];
        let finish;
        pt.test = t => {
            tested.push(t.version);
            return tested.length == 1
                ? new Promise(r => finish = r) : Promise.resolve();
        };
        pt.run();
        const step = v => ({ status: "stepping", step: { kind: "k3s",
            phase: "pull", to: v, servers: ["cp"], images: [IMG] } });
        states.next(step("v1"));
        await new Promise(r => setTimeout(r, 5));
        states.next(step("v2"));
        states.next(step("v3"));
        await new Promise(r => setTimeout(r, 5));
        assert.deepEqual(tested, ["v1"]);
        finish();
        await new Promise(r => setTimeout(r, 5));
        assert.deepEqual(tested, ["v1", "v3"]);
    });

    test("watches again when ConfigDB refuses the watch", async () => {
        const { Subject, firstValueFrom, throwError } = await import("rxjs");
        const states = new Subject();
        const { pt } = pull_test(() => ({}));
        pt.watch_retry = 1;
        let tries = 0;
        pt.fplus.ConfigDB = { watch_config: () => tries++ == 0
            ? throwError(() => new Error("Notify request failed"))
            : states };
        const got = firstValueFrom(pt.targets());
        await new Promise(r => setTimeout(r, 20));
        states.next({ status: "stepping", step: { kind: "k3s", phase: "pull",
            to: "v1.33.13+k3s2", servers: ["cp"], images: [IMG] } });
        assert.equal((await got).version, "v1.33.13+k3s2");
        assert.equal(tries, 2);
    });
});

describe("ClusterStatus", () => {
    test("sends status to the Cluster Manager as a merge patch", async () => {
        const sent = [];
        const fplus = { Fetch: { fetch: async o => { sent.push(o); return { status: 204 }; } } };
        await new ClusterStatus({ fplus, cluster: "c1" }).patch({ hosts: [] });
        assert.equal(sent[0].service, Edge.Service.EdgeDeployment);
        assert.equal(sent[0].url, "v1/cluster/c1/edge-status");
        assert.equal(sent[0].method, "PATCH");
        assert.deepEqual(JSON.parse(sent[0].body), { hosts: [] });
    });

    test("throws when refused, so the caller retries", async () => {
        const fplus = { Fetch: { fetch: async () => ({ status: 403 }) } };
        await assert.rejects(
            new ClusterStatus({ fplus, cluster: "c1" }).patch({}), /403/);
    });
});
