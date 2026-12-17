/*
 * ACS Edge Agent
 * Edge Agent demo: the Kubernetes manifests of the demo plant
 * Copyright 2026 University of Sheffield
 *
 *   demo-manifests [--tag <tag>] [--image <image>]
 *
 * Prints the namespace, the `demo-plant` Deployment and its Service as
 * a Kubernetes List. JSON is YAML, so `kubectl apply -f` takes the
 * output as it is. One pod runs every mock of the demo plant from the
 * `acs-rig-mocks` image. The image is not pulled, so build it for the
 * node's architecture and import it into the node first.
 */

import { CONTROL_PORT } from "../rig.js";
import { DEMO_HOST, DEMO_MOCKS } from "../mocks/live.js";

export const NAMESPACE = "acs-demo";
export const NAME = "demo-plant";
export const IMAGE = "acs-rig-mocks";

export function demo_manifests (image: string) {
    const labels = {
        "app.kubernetes.io/name":       "acs-rig-mocks",
        "app.kubernetes.io/component":  NAME,
    };
    const ports = DEMO_MOCKS.map(m => ({ name: m.id, port: m.port }));
    ports.push({ name: "control", port: CONTROL_PORT });
    const items = [
        { apiVersion: "v1", kind: "Namespace", metadata: { name: NAMESPACE } },
        {
            apiVersion: "apps/v1", kind: "Deployment",
            metadata: { name: NAME, namespace: NAMESPACE, labels },
            spec: {
                replicas: 1,
                strategy: { type: "Recreate" },
                selector: { matchLabels: labels },
                template: {
                    metadata: { labels },
                    spec: {
                        containers: [{
                            name: "plant", image, imagePullPolicy: "IfNotPresent",
                            args: ["run-mocks", "--demo", "cell4", "--advertise", DEMO_HOST],
                            ports: ports.map(p => ({ name: p.name, containerPort: p.port })),
                            readinessProbe: {
                                httpGet: { path: "/status", port: CONTROL_PORT },
                                periodSeconds: 10,
                            },
                            resources: {
                                requests: { cpu: "100m", memory: "1Gi" },
                                limits: { memory: "1Gi" },
                            },
                            /* OpcuaMock keeps its certificates under /tmp. */
                            volumeMounts: [{ name: "tmp", mountPath: "/tmp" }],
                        }],
                        volumes: [{ name: "tmp", emptyDir: {} }],
                    },
                },
            },
        },
        {
            apiVersion: "v1", kind: "Service",
            metadata: { name: NAME, namespace: NAMESPACE, labels },
            spec: {
                selector: labels,
                ports: ports.map(p => ({ name: p.name, port: p.port, targetPort: p.port })),
            },
        },
    ];
    return { apiVersion: "v1", kind: "List", items };
}

function parse_args (argv: string[]) {
    const opts: { [k: string]: string } = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith("--") || i + 1 >= argv.length)
            throw new Error("Usage: demo-manifests [--tag <tag>] [--image <image>]");
        opts[a.slice(2)] = argv[++i];
    }
    return opts;
}

function main () {
    const args = parse_args(process.argv.slice(2));
    const image = args.image ?? `${IMAGE}:${args.tag ?? "dev"}`;
    process.stdout.write(JSON.stringify(demo_manifests(image), null, 1) + "\n");
}

if (process.argv[1]?.match(/manifests\.[jt]s$/))
    main();
