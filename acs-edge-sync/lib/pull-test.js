/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Sync Op
 * Check every host can pull the k3s upgrade images before a step
 * Copyright 2026 University of Sheffield AMRC
 */

import crypto           from "crypto";

import * as k8s         from "@kubernetes/client-node";
import rx               from "rxjs";

import { Edge }         from "./uuids.js";

/* Waiting reasons which mean the image could not be pulled. */
const PULL_ERRORS = new Set(["ErrImagePull", "ImagePullBackOff",
    "InvalidImageName", "ErrImageNeverPull", "RegistryUnavailable"]);

const NOT_FOUND = /code = NotFound|manifest unknown/;

/* How long a host may take to pull, and how often we look. */
const DEADLINE = 5 * 60 * 1000;
const POLL = 5000;
/* How soon we try again after a host failed to pull. */
const RETRY = 10 * 60 * 1000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* The pod that pulls the images on one host. Each image is a container
 * with a command that doesn't exist: we only want the image pulled,
 * and that works for any image. The pull also leaves the images on the
 * host for the upgrade, which uses them if present. */
export function pull_pod (opts) {
    const { host, version, images, namespace } = opts;
    const hash = crypto.createHash("sha1")
        .update(`${version} ${host}`).digest("hex").slice(0, 12);
    return {
        apiVersion: "v1",
        kind:       "Pod",
        metadata: {
            name:       `k3s-pull-${hash}`,
            namespace,
            labels: {
                "app.kubernetes.io/managed-by": "edge-sync",
                "factoryplus.app.amrc.co.uk/k3s-pull": "true",
            },
        },
        spec: {
            nodeName:       host,
            restartPolicy:  "Never",
            tolerations:    [{ operator: "Exists" }],
            terminationGracePeriodSeconds: 0,
            automountServiceAccountToken: false,
            containers: images.map((image, i) => ({
                name:               `image-${i}`,
                image,
                imagePullPolicy:    "IfNotPresent",
                command:            ["/acs-pull-test-only"],
                resources: { requests: { cpu: "1m", memory: "1Mi" } },
            })),
        },
    };
}

/* What a pull pod says about its images: { state: "ok" }, { state:
 * "failed", reason } or { state: "pending", reason }. A pull error is
 * reported as pending, because the kubelet retries it; the caller
 * gives up at its deadline. */
export function pod_result (pod) {
    const statuses = pod?.status?.containerStatuses ?? [];
    const want = pod?.spec?.containers?.length ?? 0;
    if (!statuses.length || statuses.length < want)
        return { state: "pending", reason: pod?.status?.phase ?? "Pending" };

    for (const cs of statuses) {
        const reason = cs.state?.waiting?.reason;
        if (PULL_ERRORS.has(reason))
            return { state: "pending", pull_error: true,
                reason: `${cs.image}: ${cs.state.waiting.message ?? reason}` };
        if (reason == "ContainerCreating" || reason == "PodInitializing")
            return { state: "pending", reason };
    }
    /* Every container got past pulling: it ran, failed to start, or is
     * waiting for some reason that isn't the image. */
    return { state: "ok" };
}

export class PullTest {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.cluster    = opts.cluster;
        this.status     = opts.status;
        this.namespace  = opts.namespace;
        this.extra      = opts.extra_images ?? [];
        this.deadline   = opts.deadline ?? DEADLINE;
        this.poll       = opts.poll ?? POLL;
        this.retry      = opts.retry ?? RETRY;
        this.watch_retry = opts.watch_retry ?? 30000;
        this.core       = opts.core
            ?? opts.kubeconfig.makeApiClient(k8s.CoreV1Api);

        this.log = this.fplus.debug.log.bind(this.fplus.debug, "pull");
    }

    async init () { return this; }

    /* The steps the Cluster Manager wants tested: it publishes the
     * step's version, hosts and images in the cluster's platform state
     * while the step is in its pull phase. */
    targets () {
        return rx.defer(() => this.fplus.ConfigDB
            .watch_config(Edge.App.PlatformState, this.cluster))
            .pipe(
                /* A failed watch mustn't take edge-sync down with it. */
                rx.retry({ delay: e => {
                    this.log("Can't watch platform state: %s", e.message);
                    return rx.timer(this.watch_retry);
                } }),
                /* A k3s step waiting for its pull test, or blocked
                 * because the last one failed. */
                rx.map(st => ({ st, s: st?.step })),
                rx.filter(({ st, s }) => s?.kind == "k3s" && s.phase == "pull"
                    && s.to && s.images?.length
                    && ["stepping", "blocked"].includes(st.status)),
                rx.map(({ st, s }) => ({
                    version:    s.to,
                    hosts:      [...s.servers ?? [], ...s.agents ?? []],
                    images:     [...new Set([...s.images, ...this.extra])],
                    failed:     st.status == "blocked" && st.reason == "image-pull",
                })),
                rx.distinctUntilChanged((a, b) =>
                    JSON.stringify(a) == JSON.stringify(b)));
    }

    run () {
        this.targets().pipe(
            /* After a failed test, test again every so often until
             * the Cluster Manager moves on. */
            rx.switchMap(t => (t.failed
                ? rx.timer(this.retry, this.retry) : rx.of(0))
                .pipe(rx.map(() => t))),
            rx.tap(t => this.wanted = t),
            /* A step that arrives during a test waits for it, and only
             * the newest step left waiting is tested. */
            rx.concatMap(t => t !== this.wanted ? rx.EMPTY
                : rx.from(this.test(t)
                    .catch(e => this.log("Pull test failed: %s", e)))),
        ).subscribe();
    }

    /* Pull the step's images on every host it moves, and report how
     * each got on. */
    async test (target) {
        const { version, hosts, images } = target;
        this.log("Testing %s can pull %s", hosts.join(", "), images.join(", "));

        const report = Object.fromEntries(hosts.map(h =>
            [h, { state: "pending" }]));
        await this.report(version, images, report);

        await Promise.all(hosts.map(async host => {
            report[host] = await this.test_host(host, version, images);
            this.log("%s: %o", host, report[host]);
        }));
        await this.report(version, images, report);
        return report;
    }

    report (version, images, hosts) {
        return this.status.patch({ pull: {
            version, images, hosts,
            checked: new Date().toISOString(),
        } });
    }

    async test_host (host, version, images) {
        const pod = pull_pod({ host, version, images,
            namespace: this.namespace });
        const { name, namespace } = pod.metadata;

        await this.delete_pod(name);
        try {
            await this.core.createNamespacedPod({ namespace, body: pod });
            const until = Date.now() + this.deadline;
            let last;
            while (Date.now() < until) {
                const now = await this.core.readNamespacedPod({ name, namespace })
                    .catch(() => null);
                last = pod_result(now);
                if (last.state == "ok") return { state: "ok" };
                /* The registry says the image doesn't exist, which
                 * retrying won't change. */
                if (last.pull_error && NOT_FOUND.test(last.reason))
                    return { state: "failed", reason: last.reason };
                await sleep(this.poll);
            }
            return { state: "failed",
                reason: last?.pull_error ? last.reason
                    : `not pulled after ${this.deadline / 1000}s: ${last?.reason}` };
        }
        catch (e) {
            return { state: "failed", reason: `can't test: ${e.message ?? e}` };
        }
        finally {
            await this.delete_pod(name);
        }
    }

    delete_pod (name) {
        return this.core.deleteNamespacedPod({
            name, namespace: this.namespace, gracePeriodSeconds: 0,
        }).catch(() => {});
    }
}
