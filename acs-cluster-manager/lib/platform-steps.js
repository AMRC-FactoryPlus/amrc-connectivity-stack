/*
 * ACS Cluster Manager
 * Move each edge cluster's k3s and Flux up to this release's pin
 * Copyright 2026 University of Sheffield AMRC
 */

import fs_p     from "node:fs/promises";
import path     from "node:path";

import rx       from "rxjs";
import yaml     from "yaml";

import { Checkout }     from "./checkout.js";
import { LADDER_PATH, Ladder } from "./ladder.js";
import { plan_estate }  from "./platform-plan.js";
import { Edge }         from "./uuids.js";

/* Where the Plans and the migrate Job go in a cluster's repo. Not
 * edo/cluster, which is rewritten whenever the cluster's Flux setup
 * changes. */
export const PLATFORM_DIR = ["edo", "platform"];
export const PLAN_FILE = "k3s-upgrade.yaml";
export const MIGRATE_FILE = "flux-migrate.yaml";
/* The Kustomization that applies the cluster's Flux folder. It is
 * never moved or removed: a commit without it makes Flux delete its
 * own controllers. */
export const FLUX_DIR = ["edo", "cluster"];
export const FLUX_FILE = "flux-system.yaml";

/* How often we look at every cluster again, as well as when its
 * settings or its report change. */
const RECHECK = 5 * 60 * 1000;
/* How often we read the ladder again. It changes only when ACS is
 * upgraded. */
const LADDER_RECHECK = 30 * 60 * 1000;

const same_state = (a, b) => {
    if (!a || !b) return false;
    const { since: _a, ...x } = a;
    const { since: _b, ...y } = b;
    return JSON.stringify(x) == JSON.stringify(y);
};

/* The path a cluster's flux-system Kustomization applies, from the
 * file's text, without the leading ./ */
export function kustomization_folder (text) {
    if (!text) return null;
    const doc = yaml.parseAllDocuments(text)
        .map(d => d.toJS())
        .find(d => d?.kind == "Kustomization");
    return doc?.spec?.path?.replace(/^\.\//, "").replace(/\/$/, "") ?? null;
}

/* The same file with its path changed. */
export function set_kustomization_folder (text, folder) {
    const docs = yaml.parseAllDocuments(text);
    for (const d of docs) {
        if (d.get("kind") == "Kustomization")
            d.setIn(["spec", "path"], `./${folder}`);
    }
    return docs.map(d => d.toString({ directives: true })).join("");
}

/* Look through every YAML file in a checkout for an apiVersion the
 * next Flux no longer serves. Returns the first, or null. */
export async function find_removed_apis (dir, removes) {
    const gone = new Set(removes);
    const walk = async rel => {
        const entries = await fs_p.readdir(path.join(dir, rel),
            { withFileTypes: true });
        for (const e of entries) {
            if (e.name == ".git") continue;
            const file = path.join(rel, e.name);
            if (e.isDirectory()) {
                const found = await walk(file);
                if (found) return found;
                continue;
            }
            if (!/\.ya?ml$/.test(e.name)) continue;
            const text = await fs_p.readFile(path.join(dir, file), "utf8");
            for (const doc of yaml.parseAllDocuments(text)) {
                const api = doc.errors.length ? null : doc.get?.("apiVersion");
                if (gone.has(api)) return { file, api };
            }
        }
        return null;
    };
    return walk("");
}

/* Keeps each edge cluster's k3s and Flux moving up to the pin, as its
 * platform settings say. Every cluster that reports gets a platform
 * state entry, so the Admin UI can show the whole estate and edge-sync
 * knows what to do next. */
export class PlatformSteps {
    constructor (opts) {
        this.fplus      = opts.fplus;
        this.clusters   = opts.clusters;
        this.registries = opts.registries ?? {};
        this.recheck    = opts.recheck ?? RECHECK;
        this.clone      = opts.clone ?? (o => Checkout.clone(o));
        this.fetch_file = opts.fetch_file ?? (o => Checkout.fetch_file(o));
        this.now        = opts.now ?? (() => new Date());

        this.log = this.fplus.debug.bound("platform");
        this.cdb = this.fplus.ConfigDB;

        this.ladder = opts.ladder ?? null;
        this.ladder_read = 0;
        /* What we last saw in each cluster's repo: Map(uuid, Map(file,
         * text or null)). Saves cloning a repo to find nothing has
         * changed. */
        this.written = new Map();
        /* The folder each cluster's flux-system Kustomization applies,
         * and the clusters whose repo has none. */
        this.folders = new Map();
        this.bare = new Set();
        /* The latest repo check of each cluster's Flux step. */
        this.repo_checks = new Map();
        /* What we last saw, for the API's view of the whole estate. */
        this.latest = { settings: new Map(), status: new Map(),
            states: new Map() };
    }

    run () {
        const { App } = Edge;
        const settings = this.cdb.search_app(App.Platform);
        const status = this.cdb.search_app(App.EdgeStatus);
        const states = this.cdb.search_app(App.PlatformState);
        const ticks = rx.timer(0, this.recheck);

        this.subscription = rx.combineLatest(
            [settings, status, states, ticks],
        ).pipe(
            rx.debounceTime(2000),
            rx.exhaustMap(([s, st, ps]) =>
                rx.from(this.check_all(s, st, ps)
                    .catch(e => this.log("Platform check failed: %s", e)))),
        ).subscribe();
    }

    /* Read the ladder from the helm charts repo. Until it can be read,
     * nothing moves. */
    async load_ladder () {
        const now = Date.now();
        if (this.ladder && now - this.ladder_read < LADDER_RECHECK)
            return this.ladder;
        const helm = this.clusters?.config?.repo?.helm?.uuid;
        if (!helm) return this.ladder;
        try {
            const text = await this.fetch_file({ fplus: this.fplus,
                uuid: helm, path: LADDER_PATH });
            if (!text) {
                this.log("The helm charts repo has no %s", LADDER_PATH);
                return this.ladder;
            }
            const ladder = Ladder.parse(text, { registries: this.registries });
            if (ladder.pin.k3s != this.ladder?.pin.k3s
                    || ladder.pin.flux != this.ladder?.pin.flux)
                this.log("Edge pin is k3s %s, Flux %s",
                    ladder.pin.k3s, ladder.pin.flux);
            this.ladder = ladder;
            this.ladder_read = now;
        }
        catch (e) {
            this.log("Can't read the ladder: %s", e);
        }
        return this.ladder;
    }

    async check_all (settings, status, states = new Map()) {
        this.latest = { settings, status, states };
        const ladder = await this.load_ladder();
        if (!ladder) return;

        const clusters = [];
        for (const uuid of status.keys()) {
            const state = states.get(uuid);
            /* A state from before Flux steps has no `status`. */
            const prev = state?.status ? state : {};
            clusters.push({
                uuid,
                settings:   settings.get(uuid) ?? {},
                status:     status.get(uuid),
                state:      prev,
                folder:     await this.folder(uuid, prev),
                bare:       this.bare.has(uuid),
                repo_check: this.repo_check(uuid),
            });
        }

        const plan = plan_estate(clusters, ladder, { now: this.now() });
        for (const [uuid, { state, actions }] of plan) {
            await this.apply(uuid, actions, ladder)
                .catch(e => this.log("Platform step for %s failed: %s", uuid, e));
            await this.publish(uuid, state, states.get(uuid))
                .catch(e => this.log("Platform state for %s failed: %s", uuid, e));
        }
    }

    /* The folder a cluster's flux-system Kustomization applies. */
    async folder (uuid, prev) {
        if (this.folders.has(uuid)) return this.folders.get(uuid);
        let folder = prev?.flux?.folder ?? null;
        if (!folder) {
            const co = await this.clone({ fplus: this.fplus, uuid })
                .catch(e => { this.log("Can't clone %s: %s", uuid, e); });
            if (!co) return null;
            const text = await co.read_file(...FLUX_DIR, FLUX_FILE);
            await co.dispose();
            folder = kustomization_folder(text);
            /* A repo with no flux-system Kustomization belongs to a
             * cluster whose Flux ACS didn't install. */
            if (!text) this.bare.add(uuid);
        }
        if (folder) this.folders.set(uuid, folder);
        return folder;
    }

    repo_check (uuid) {
        const rc = this.repo_checks.get(uuid);
        if (!rc) return null;
        return { ...rc, stale: !rc.ok
            && this.now() - rc.at > this.recheck };
    }

    async publish (uuid, state, have) {
        if (same_state(state, have)) return;
        if (state.status != have?.status || state.step?.phase != have?.step?.phase)
            this.log("Platform on %s: %s%s%s", uuid, state.status,
                state.reason ? ` (${state.reason})` : "",
                state.step ? ` ${state.step.id} ${state.step.phase}` : "");
        const since = state.status == have?.status && have?.since
            ? have.since : this.now().toISOString();
        await this.cdb.put_config(Edge.App.PlatformState, uuid,
            { ...state, since });
    }

    /* Whether an action would change what we last saw in the repo. */
    changes (uuid, action) {
        const seen = this.written.get(uuid) ?? new Map();
        const want = f => seen.has(f) ? seen.get(f) !== action.text : true;
        switch (action.do) {
        case "plans":   return want(PLAN_FILE);
        case "migrate": return want(MIGRATE_FILE);
        case "switch":
        case "rollback":
            return this.folders.get(uuid) != action.folder
                || seen.get(MIGRATE_FILE) !== null;
        case "check":   return true;
        }
        return false;
    }

    /* Make a cluster's repo match the plan. */
    async apply (uuid, actions, ladder) {
        const todo = actions.filter(a => this.changes(uuid, a));
        if (!todo.length) return;

        const seen = this.written.get(uuid) ?? new Map();
        this.written.set(uuid, seen);
        const co = await this.clone({ fplus: this.fplus, uuid });
        try {
            const messages = [];
            const file = (name, text) => async () => {
                const have = await co.read_file(...PLATFORM_DIR, name) ?? null;
                seen.set(name, text);
                if (have === text) return false;
                if (text == null)
                    await co.unlink_file(...PLATFORM_DIR, name);
                else
                    await co.write_file([...PLATFORM_DIR, name].join("/"), text);
                return true;
            };
            const move = async (folder, why) => {
                const text = await co.read_file(...FLUX_DIR, FLUX_FILE);
                if (!text) throw new Error(`${uuid} has no ${FLUX_FILE}`);
                if (kustomization_folder(text) != folder) {
                    await co.write_file([...FLUX_DIR, FLUX_FILE].join("/"),
                        set_kustomization_folder(text, folder));
                    messages.push(why);
                }
                this.folders.set(uuid, folder);
            };

            for (const a of todo) {
                switch (a.do) {
                case "plans":
                    if (await file(PLAN_FILE, a.text)())
                        messages.push(a.text
                            ? "Upgrade k3s: " + /to (\S+)\.$/m.exec(a.text)?.[1]
                            : "Remove the k3s upgrade Plans.");
                    break;
                case "migrate":
                    if (await file(MIGRATE_FILE, a.text)())
                        messages.push("Run flux migrate before moving Flux.");
                    break;
                case "switch":
                    await file(MIGRATE_FILE, null)();
                    await move(a.folder, `Move Flux to ${a.folder}.`);
                    break;
                case "rollback":
                    await file(MIGRATE_FILE, null)();
                    await move(a.folder, `Move Flux back to ${a.folder}: `
                        + "the new version didn't become ready.");
                    break;
                case "check": {
                    const entry = ladder.flux.find(e => e.version == a.step.to);
                    const found = await find_removed_apis(co.path_for(),
                        entry?.removes ?? []);
                    this.repo_checks.set(uuid, { id: a.step.id,
                        ok: !found, ...found, at: this.now() });
                    if (found)
                        this.log("%s's repo uses %s in %s", uuid,
                            found.api, found.file);
                    break;
                }
                }
            }

            if (messages.length) {
                this.log("Changing %s's repo: %s", uuid, messages.join(" "));
                await co.push(messages.join("\n"));
            }
            else
                await co.dispose();
        }
        catch (e) {
            await co.dispose();
            throw e;
        }
    }
}
