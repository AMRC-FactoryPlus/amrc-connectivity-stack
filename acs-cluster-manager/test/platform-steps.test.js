/*
 * ACS Cluster Manager
 * Tests for the runner that writes platform steps into cluster repos
 * Copyright 2026 University of Sheffield AMRC
 */

import assert           from "node:assert/strict";
import fs               from "node:fs";
import fs_p             from "node:fs/promises";
import os               from "node:os";
import path             from "node:path";
import { describe, test } from "node:test";

import { Ladder }       from "../lib/ladder.js";
import { PlatformSteps, find_removed_apis, kustomization_folder,
    set_kustomization_folder } from "../lib/platform-steps.js";
import { Edge }         from "../lib/uuids.js";

const LADDER_TEXT = fs.readFileSync(new URL(
    "../../edge-helm-charts/charts/platform/ladder.yaml", import.meta.url), "utf8");
const NOW = new Date("2026-12-02T10:00:00Z");
const HELM = "helm-repo";

const KUST = `---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: flux-system
  namespace: fplus-edge
spec:
  interval: 3h0m0s
  path: ./flux-system
  prune: true
  sourceRef:
    kind: GitRepository
    name: helm-charts
`;

/* A fake Git service: one repo per cluster, as a Map of files. Each
 * clone is a real directory, so the repo check can walk it. */
function fake_git (repos) {
    const pushes = [];
    const clone = async ({ uuid }) => {
        const dir = await fs_p.mkdtemp(path.join(os.tmpdir(), "pm-"));
        for (const [f, text] of repos.get(uuid) ?? []) {
            await fs_p.mkdir(path.dirname(path.join(dir, f)), { recursive: true });
            await fs_p.writeFile(path.join(dir, f), text);
        }
        const p = (...a) => path.join(dir, ...a.flatMap(x => x.split("/")));
        return {
            path_for: (...a) => p(...a),
            read_file: f => fs_p.readFile(p(...[f].flat(), ...[]), "utf8")
                .catch(() => undefined),
            write_file: async (f, text) => {
                await fs_p.mkdir(path.dirname(p(f)), { recursive: true });
                await fs_p.writeFile(p(f), text);
            },
            unlink_file: (...a) => fs_p.unlink(p(...a)).catch(() => {}),
            push: async message => {
                const files = new Map();
                const walk = async rel => {
                    for (const e of await fs_p.readdir(path.join(dir, rel),
                            { withFileTypes: true })) {
                        const f = path.join(rel, e.name);
                        if (e.isDirectory()) await walk(f);
                        else files.set(f, await fs_p.readFile(path.join(dir, f), "utf8"));
                    }
                };
                await walk("");
                repos.set(uuid, files);
                pushes.push([uuid, message]);
                await fs_p.rm(dir, { recursive: true });
            },
            dispose: () => fs_p.rm(dir, { recursive: true, force: true }),
        };
    };
    /* read_file is called with path parts; make that work too. */
    const wrap = async o => {
        const co = await clone(o);
        const read = co.read_file;
        co.read_file = (...a) => read(a.join("/"));
        return co;
    };
    return { clone: wrap, pushes };
}

function setup (files) {
    const repos = new Map([["c1", new Map(Object.entries(files))]]);
    const git = fake_git(repos);
    const puts = [];
    const fplus = {
        debug: { bound: () => () => {} },
        ConfigDB: { put_config: async (app, obj, conf) => puts.push([app, obj, conf]) },
    };
    const steps = new PlatformSteps({
        fplus,
        clusters:   { config: { repo: { helm: { uuid: HELM } } } },
        clone:      git.clone,
        fetch_file: async ({ uuid, path: p }) =>
            uuid == HELM && p == "platform/ladder.yaml" ? LADDER_TEXT : undefined,
        now:        () => NOW,
    });
    return { steps, repos, puts, pushes: git.pushes };
}

const status = (k3s, flux, more = {}) => new Map([["c1", {
    hosts: [{ hostname: "gw", k8s_version: k3s, control_plane: true, ready: true }],
    upgrade_controller: true,
    flux: { version: flux, controllers: { a: `v${flux}` }, ready: true },
    reported: NOW.toISOString(),
    ...more,
}]]);

describe("the Kustomization path", () => {
    test("is read and changed without touching the rest", () => {
        assert.equal(kustomization_folder(KUST), "flux-system");
        const moved = set_kustomization_folder(KUST, "flux-system-v2.8.8");
        assert.equal(kustomization_folder(moved), "flux-system-v2.8.8");
        assert.equal(moved.replace("flux-system-v2.8.8", "flux-system"), KUST);
    });
});

describe("the repo check", () => {
    test("finds an API version the next Flux removes", async () => {
        const dir = await fs_p.mkdtemp(path.join(os.tmpdir(), "pm-"));
        await fs_p.mkdir(path.join(dir, "by-hand"));
        await fs_p.writeFile(path.join(dir, "by-hand/ok.yaml"),
            "apiVersion: v1\nkind: ConfigMap\n");
        await fs_p.writeFile(path.join(dir, "by-hand/old.yaml"),
            "apiVersion: v1\nkind: ConfigMap\n---\n"
            + "apiVersion: notification.toolkit.fluxcd.io/v1beta2\nkind: Alert\n");
        assert.deepEqual(await find_removed_apis(dir,
            ["notification.toolkit.fluxcd.io/v1beta2"]),
            { file: "by-hand/old.yaml", api: "notification.toolkit.fluxcd.io/v1beta2" });
        assert.equal(await find_removed_apis(dir, ["x/v1"]), null);
        await fs_p.rm(dir, { recursive: true });
    });
});

describe("PlatformSteps", () => {
    test("reads the ladder from the helm charts repo", async () => {
        const { steps } = setup({});
        const ladder = await steps.load_ladder();
        assert.ok(ladder instanceof Ladder);
        assert.equal(ladder.pin.flux, "2.9.6");
    });

    test("finds the folder from the repo, and publishes the state", async () => {
        const { steps, puts } = setup({ "edo/cluster/flux-system.yaml": KUST });
        await steps.check_all(new Map(), status("v1.34.13+k3s1", "2.7.5"));
        const [[app, obj, state]] = puts;
        assert.equal(app, Edge.App.PlatformState);
        assert.equal(obj, "c1");
        assert.equal(state.flux.folder, "flux-system");
        assert.equal(state.step.id, "flux-2.8.8");
        assert.equal(state.since, NOW.toISOString());
    });

    test("leaves a cluster whose repo has no Flux setup alone", async () => {
        const { steps, puts, pushes } = setup({ "README.md": "central" });
        await steps.check_all(new Map(), status("v1.33.5+k3s1", "2.7.5"));
        await steps.check_all(new Map(), status("v1.33.5+k3s1", "2.7.5"));
        assert.equal(puts[0][2].status, "reported-only");
        assert.deepEqual(pushes, []);
    });

    test("takes a Flux step through the repo", async () => {
        const { steps, repos, puts, pushes } = setup({
            "edo/cluster/flux-system.yaml": KUST,
            "by-hand/app.yaml": "apiVersion: v1\nkind: ConfigMap\n",
        });
        const run = async st => {
            const prev = puts.at(-1)?.[2];
            await steps.check_all(new Map(), st,
                new Map(prev ? [["c1", prev]] : []));
            return puts.at(-1)[2];
        };

        /* The repo check runs straight away and finds nothing. */
        let s = await run(status("v1.34.13+k3s1", "2.7.5"));
        assert.equal(s.step.phase, "check");
        assert.equal(steps.repo_check("c1").ok, true);

        s = await run(status("v1.34.13+k3s1", "2.7.5"));
        assert.equal(s.step.phase, "migrate");
        assert.ok(repos.get("c1").get("edo/platform/flux-migrate.yaml")
            .includes("flux-cli:v2.7.5"));

        s = await run(status("v1.34.13+k3s1", "2.7.5", { flux: {
            version: "2.7.5", controllers: { a: "v2.7.5" }, ready: true,
            stored: { "x.fluxcd.io": ["v1"] },
            migrate: { name: "flux-migrate-2-7-5", state: "done" } } }));
        assert.equal(s.step.phase, "verify");
        const repo = repos.get("c1");
        assert.equal(repo.has("edo/platform/flux-migrate.yaml"), false);
        assert.equal(kustomization_folder(repo.get("edo/cluster/flux-system.yaml")),
            "flux-system-v2.8.8");
        assert.deepEqual(pushes.map(p => p[1]), [
            "Run flux migrate before moving Flux.",
            "Move Flux to flux-system-v2.8.8.",
        ]);
    });

    test("doesn't clone a repo that already matches", async () => {
        const { steps, pushes } = setup({ "edo/cluster/flux-system.yaml":
            set_kustomization_folder(KUST, "flux-system-v2.9.6") });
        let clones = 0;
        const clone = steps.clone;
        steps.clone = o => { clones++; return clone(o); };
        const st = status("v1.35.10+k3s1", "2.9.6");
        await steps.check_all(new Map(), st);
        await steps.check_all(new Map(), st);
        /* Once for the folder, once to find no Plans to remove. */
        assert.equal(clones, 2);
        assert.equal(pushes.length, 0);
    });
});
