/*
 * ACS Gateway Depot
 * The gateways and what happens to them.
 * Copyright 2026 University of Sheffield AMRC
 */

import crypto from "crypto";
import timers from "timers/promises";

import { State }        from "./constants.js";
import { DepotError }   from "./errors.js";
import { build_autoinstall, hash_password, random_password }
    from "./autoinstall.js";
import { parse_sealing_keys } from "./sealing-key.js";

const PENDING_EXPIRY = 15 * 60 * 1000;
const ONLINE = 90 * 1000;
const LOG_LIMIT = 16000;
const JOURNAL_LIMIT = 64000;
const LOST_JOB = 45 * 1000;
const MAX_NTP = 8;

/* Each line of a gateway's log starts with the UTC time it was written,
 * to the second, and a space. The Admin UI shows the time in a column
 * of its own. Lines from before the times were added have none. */
const STAMPED = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ /;

/* The log stamp for a time in milliseconds. */
export function log_stamp (ms) {
    return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
}

/* Stamp each line of some log text that has no time of its own, with
 * the time it arrived. `fresh` says whether the text starts a new line;
 * when it carries on a line already in the log, that line keeps the
 * time it started with. */
export function stamp_lines (text, ms, fresh = true) {
    const stamp = log_stamp(ms);
    return text.split("\n").map((line, i, all) => {
        if (i == 0 && !fresh) return line;
        if (i == all.length - 1 && line == "") return line;
        if (line == "" || STAMPED.test(line)) return line;
        return `${stamp} ${line}`;
    }).join("\n");
}

/* A list of time servers, from an array or from text with one or more
 * servers separated by spaces, commas or new lines. */
export function server_list (value) {
    const items = Array.isArray(value) ? value : String(value ?? "").split(/[\s,]+/);
    return items.map(v => String(v).trim()).filter(Boolean);
}

const MAX_RULES = 32;

const valid_cidr = s => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(s);
    return !!m && m.slice(1, 5).every(o => Number(o) <= 255) && Number(m[5]) <= 32;
};

/* The extra inbound rules for the northbound port, from the approve
 * form: [{ proto, port, source }], where port is a number or a range
 * such as 8000-8010 and source is an optional IPv4 address with a
 * prefix length. */
export function firewall_rules (value) {
    if (value == null || value === "") return [];
    if (!Array.isArray(value))
        throw new DepotError(400, "Give the firewall rules as a list.");
    if (value.length > MAX_RULES)
        throw new DepotError(400, `Give at most ${MAX_RULES} firewall rules.`);
    return value.map(r => {
        const rule = {
            proto:  String(r?.proto ?? "").trim().toLowerCase(),
            port:   String(r?.port ?? "").trim(),
            source: String(r?.source ?? "").trim(),
        };
        const ports = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(rule.port);
        const [lo, hi] = ports ? [Number(ports[1]), Number(ports[2] ?? ports[1])] : [0, 0];
        if (!["tcp", "udp"].includes(rule.proto) || !ports
            || lo < 1 || hi > 65535 || lo > hi
            || (rule.source && !valid_cidr(rule.source)))
            throw new DepotError(400,
                "Give each firewall rule as tcp or udp, a port from 1 to 65535 or a range such as 8000-8010, and optionally a source such as 192.0.2.0/24.");
        return rule;
    });
}

const valid_server = s => s.length <= 253 && /^[A-Za-z0-9.:-]+$/.test(s);

/* The optional K3s settings for a new cluster, from the onboard form.
 * Empty fields keep the K3s default. */
export function k3s_options (body) {
    const opts = {};
    const gc = String(body?.terminated_pod_gc_threshold ?? "").trim();
    if (gc) {
        if (!/^[1-9]\d{0,6}$/.test(gc))
            throw new DepotError(400,
                "The number of finished pods to keep must be a whole number from 1 to 9999999.");
        opts.terminated_pod_gc_threshold = Number(gc);
    }
    return opts;
}

/* The time a gateway installs updates, and reboots if one needs it,
 * when nobody chose one. */
export const DEFAULT_UPDATE_TIME = "04:00";
/* The control planes of one cluster install updates at least this many
 * minutes apart, so one is back up before the next reboots. */
const UPDATE_GAP = 30;
const DAY = 24 * 60;

const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/* A time of day for a gateway's updates, from a form: "" when none was
 * given, otherwise HH:MM. The gateway reads it in its own time zone. */
export function update_time (value) {
    const text = String(value ?? "").trim();
    if (!text) return "";
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
    if (!m)
        throw new DepotError(400,
            "Give the update time as a time of day from 00:00 to 23:59.");
    return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/* A time for a control plane's updates that is at least UPDATE_GAP
 * minutes from each of `taken`, the times of the cluster's other
 * control planes: `prefer` if it is clear of them, or else the first of
 * 04:00, 04:30, 05:00 and so on round the clock. */
export function free_update_time (taken, prefer = "") {
    const used = taken.map(minutes);
    const clear = t => used.every(u => {
        const d = Math.abs(t - u);
        return Math.min(d, DAY - d) >= UPDATE_GAP;
    });
    if (prefer && clear(minutes(prefer))) return prefer;
    const start = minutes(DEFAULT_UPDATE_TIME);
    for (let i = 0; i < DAY / UPDATE_GAP; i++) {
        const t = (start + i * UPDATE_GAP) % DAY;
        if (clear(t)) return hhmm(t);
    }
    return prefer || DEFAULT_UPDATE_TIME;
}

/* True for a gateway whose agent was installed before update times
 * could be chosen. Such an agent reports no update time, ignores one
 * sent to it, and installs updates at 04:00. */
export const fixed_update_time = box => !!box?.report && !box.report.update_time;

const FIXED_UPDATE_TIME = "This gateway was installed before its update time could be chosen, so it installs updates at 04:00. Reinstall it to choose another time.";

/* The update time a gateway has: the one it was given, or the
 * default. */
export const update_time_of = box => (fixed_update_time(box) ? DEFAULT_UPDATE_TIME
    : box?.settings?.update_time || DEFAULT_UPDATE_TIME);

function sha256 (text) {
    return crypto.createHash("sha256").update(text).digest("hex");
}

function same (a, b) {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length == y.length && crypto.timingSafeEqual(x, y);
}

/* A gateway that runs its cluster's control plane: the one that created
 * the cluster, or one that joined it as a control plane. Every cluster
 * the depot creates keeps its datastore in embedded etcd, so it can
 * have more than one. */
export const is_control_plane = box =>
    box?.onboard?.mode == "create" || box?.onboard?.role == "control-plane";

/* The role a person chose for a gateway that joins a cluster. */
const ROLES = ["worker", "control-plane"];

/* A hostname K3s would accept as a node name. */
const NODE_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

export class Depot {
    constructor (opts) {
        this.store      = opts.store;
        this.clusters   = opts.clusters;
        this.payload    = opts.payload;
        this.mirror     = opts.mirror;
        this.public_url = opts.public_url;
        this.defaults   = opts.defaults;
        this.has_ca     = opts.has_ca;
        /* How often to look for the gateway among its cluster's hosts. */
        this.poll       = opts.poll ?? 10000;

        this.log = opts.fplus.debug.bound("depot");

        this.jobs = new Map();      /* gateway id -> jobs to collect */
        this.running = new Map();   /* gateway id -> job it is working on */
        this.waiters = new Map();   /* job id -> what to call when it ends */
    }

    /* Onboarding is a conversation between this service and a gateway,
     * held in memory. If the service restarted in the middle of one,
     * nobody is left to finish it, so say so and let the person retry. */
    init () {
        for (const box of this.store.list()) {
            /* The same goes for moving a gateway's update time. */
            if (box.update_change && !box.update_change.error) {
                box.update_change = { ...box.update_change, error:
                    "The Gateway Depot restarted while it was moving the update time. Try again." };
                this.store.put(box);
            }
            if (box.state != State.Onboarding) continue;
            box.state = State.Failed;
            box.onboard = { ...box.onboard, error:
                "The Gateway Depot restarted during the onboarding of this gateway. Try again." };
            this.store.put(box);
        }
        return this;
    }

    settings () {
        return {
            defaults:       {
                admin_user:     this.defaults.admin_user,
                ntp_servers:    this.defaults.ntp_servers ?? [],
            },
            k3s_version:    this.payload.versions.K3S_VERSION,
        };
    }

    /* ---- gateways calling in ---- */

    check_secret (box, secret) {
        if (!box || typeof secret != "string"
            || !same(box.secret_hash, sha256(secret)))
            throw new DepotError(403, "Unknown gateway or wrong secret.");
    }

    append_log (box, text) {
        if (!text) return;
        box.log = ((box.log ?? "") + text).slice(-LOG_LIMIT);
    }

    /* The scout calls this every few seconds from the installer. The
     * first call registers the gateway as waiting for approval. Once
     * someone approves it, the answer carries the installer settings. */
    scout (body, remote_ip) {
        const { id, secret, inventory } = body;
        if (!/^[0-9a-f-]{36}$/.test(id ?? "")
            || typeof secret != "string" || secret.length < 32)
            throw new DepotError(400, "A scout must send an id and a secret.");
        if (!inventory?.nics || !inventory?.disks || !inventory?.arch)
            throw new DepotError(400, "A scout must send its inventory.");

        let box = this.store.get(id);
        if (!box) {
            box = {
                id,
                secret_hash:    sha256(secret),
                state:          State.Pending,
                first_seen:     Date.now(),
            };
            this.log("New gateway waiting for approval: %s (serial %s) from %s",
                id, inventory.serial, remote_ip);
        }
        else {
            this.check_secret(box, secret);
        }

        box.last_seen = Date.now();
        box.remote_ip = remote_ip;
        /* The hardware list is fixed once the gateway is approved, so
         * what was approved is what stays on record. */
        if (box.state == State.Pending) box.inventory = inventory;

        if (box.state == State.Approved) {
            box.state = State.Installing;
            box.install_started_at = Date.now();
            /* The installer reports its progress to a URL carrying this
             * token, because it cannot sign its requests. The token is
             * kept in memory only: after a restart the reports are
             * refused, and the install carries on regardless. */
            const progress_token = crypto.randomBytes(24).toString("base64url");
            box.progress_hash = sha256(progress_token);
            this.store.put(box);
            this.log("Gateway %s collected its settings and is installing", id);
            return {
                state:          "approved",
                autoinstall:    build_autoinstall({
                    box, settings: box.settings, progress_token,
                    payload: this.payload, public_url: this.public_url,
                    mirror: this.mirror?.for_arch(box.inventory.arch),
                }),
            };
        }
        this.store.put(box);
        return { state: box.state };
    }

    /* The Ubuntu installer posts each of its events here while it
     * installs. They go into the gateway's log, and the latest step
     * becomes install_step, so the Admin UI can show what it is doing.
     * Neither is written to the ConfigDB. */
    progress (id, token, event) {
        const box = this.store.get(id);
        if (!box?.progress_hash || typeof token != "string"
            || !same(box.progress_hash, sha256(token)))
            throw new DepotError(403, "Unknown gateway or wrong token.");
        if (box.state != State.Installing) return;

        const name = String(event?.name ?? "");
        const what = String(event?.description ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
        const type = event?.event_type;
        /* Subiquity polls its own status, which says nothing. */
        if (!what || name.includes("/Meta/")) return;
        if (type != "start" && type != "finish") return;

        const failed = type == "finish" && event.result && event.result != "SUCCESS";
        const depth = Math.max(0, name.split("/").length - 2);
        /* The time the installer gave the event, not the time it
         * arrived, so the times still show how long each step took if
         * the reports were held up. */
        const at = Number(event.timestamp);
        const stamp = log_stamp(at > 0 && at < 1e11 ? at * 1000 : Date.now());
        this.append_log(box, `${stamp} ${"  ".repeat(Math.min(depth, 6))}${type}: ${what}`
            + (failed ? ` (${String(event.result).slice(0, 20)})` : "") + "\n");
        if (type == "start") box.install_step = what;
        box.last_seen = Date.now();
    }

    /* When the install fails, the installer sends the end of its
     * journal here before it reports the failure. The progress events
     * only say which step failed; the journal says why (apt's errors,
     * for example). It is kept in memory only, like the log. */
    install_journal (id, token, text) {
        const box = this.store.get(id);
        if (!box?.progress_hash || typeof token != "string"
            || !same(box.progress_hash, sha256(token)))
            throw new DepotError(403, "Unknown gateway or wrong token.");
        if (box.state != State.Installing && box.state != State.Failed) return;

        box.install_journal = String(text ?? "")
            /* Nothing a terminal would act on, and no password hashes
             * or the token itself, in case the installer logged them. */
            .replace(/[^\n\t\x20-\x7e\u00a0-\uffff]/g, "")
            .replace(/\$(1|5|6|y|2[aby])\$[^\s'"]+/g, "<hash>")
            .split(token).join("<token>")
            .slice(-JOURNAL_LIMIT);
        box.last_seen = Date.now();
    }

    /* An installed gateway calls this every few seconds. It says what
     * it is doing, and collects a job if one is waiting. */
    checkin (id, body, remote_ip) {
        const box = this.store.get(id);
        this.check_secret(box, body.secret);

        box.last_seen = Date.now();
        box.remote_ip = remote_ip;
        if (body.report) box.report = body.report;
        /* The agent stamps the lines it writes. A gateway installed
         * before it did sends lines with no time, and those take the
         * time they arrived, which is within a few seconds of when the
         * gateway wrote them. */
        if (typeof body.log == "string")
            this.append_log(box, stamp_lines(body.log, Date.now(),
                !box.log || box.log.endsWith("\n")));

        if (body.phase == "installed" && box.state == State.Installing) {
            box.state = State.Installed;
            box.installed_at = Date.now();
        }
        else if (body.phase == "install-failed"
            && box.state == State.Installing) {
            box.state = State.Failed;
            box.install_failed = true;
            this.log("Gateway %s reported a failed install", box.id);
        }
        else if (body.phase == "ready"
            && [State.Approved, State.Installing, State.Installed]
                .includes(box.state)) {
            box.state = State.Ready;
            box.ready_at = Date.now();
        }
        else if (body.phase == "onboarded" && box.state == State.Ready) {
            /* It finished while this service was not looking. */
            box.state = State.Onboarded;
            box.onboarded_at = Date.now();
        }

        /* The end of a job. Whoever started it is waiting to hear. */
        const running = this.running.get(box.id);
        if (body.job_done && running && body.job_done.id == running.id) {
            this.running.delete(box.id);
            this.finish_job(running.id, body.job_done);
        }
        else if (running && !body.busy && !body.job_done
            && Date.now() - running.delivered > LOST_JOB) {
            /* It was handed the job, is not working on it, and never
             * said how it ended. Its agent must have restarted. */
            this.running.delete(box.id);
            this.finish_job(running.id, { ok: false, error:
                "The gateway stopped working on the job before it finished. Try again." });
        }

        this.store.put(box);

        const queue = this.jobs.get(box.id);
        if (queue?.length && !this.running.has(box.id)) {
            const job = queue.shift();
            this.running.set(box.id, { id: job.id, delivered: Date.now() });
            return { job };
        }
        return {};
    }

    /* Hand a job to a gateway and wait for it to end. Jobs are held in
     * memory only and handed over once. */
    run_job (box, job, timeout) {
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.waiters.delete(id);
                const queue = this.jobs.get(box.id) ?? [];
                this.jobs.set(box.id, queue.filter(j => j.id != id));
                if (this.running.get(box.id)?.id == id)
                    this.running.delete(box.id);
                reject(new DepotError(504, "The gateway did not finish in time."));
            }, timeout);
            /* A job nobody collects must not keep the process alive. */
            timer.unref();
            this.waiters.set(id, { resolve, reject, timer });
            this.jobs.set(box.id,
                [...(this.jobs.get(box.id) ?? []), { ...job, id }]);
        });
    }

    finish_job (id, done) {
        const waiter = this.waiters.get(id);
        if (!waiter) return;
        this.waiters.delete(id);
        clearTimeout(waiter.timer);
        if (done.ok)
            waiter.resolve(done.result ?? {});
        else
            waiter.reject(new DepotError(502,
                done.error ?? "The gateway reported a failure."));
    }

    /* ---- people ---- */

    /* What the Admin UI may see of a gateway. Never the secrets. */
    view (box) {
        // eslint-disable-next-line no-unused-vars
        const { secret_hash, password_hash, progress_hash, ...rest } = box;
        const view = { ...rest, online: this.online(box) };
        /* A replacement for one of several control planes joins one
         * that is left, instead of starting the cluster again. */
        if (box.replaces && [State.Ready, State.Failed].includes(box.state)) {
            const via = this.rejoin_via(box);
            if (via) view.rejoin_via = via.report?.hostname ?? via.id;
        }
        return view;
    }

    online (box) {
        return Date.now() - (box?.last_seen ?? 0) < ONLINE;
    }

    /* The onboarded control plane gateways of a cluster. */
    control_planes (uuid, boxes = this.store.list()) {
        return boxes.filter(b => b.state == State.Onboarded
            && is_control_plane(b) && b.onboard?.cluster?.uuid == uuid);
    }

    /* The control plane gateway a new gateway should ask to join a
     * cluster: the one in contact that created it, or else any other
     * in contact, or else the one that created it. */
    join_server (uuid, boxes = this.store.list()) {
        const cps = this.control_planes(uuid, boxes);
        const live = cps.filter(b => this.online(b));
        const first = b => b.onboard.mode == "create";
        return live.find(first) ?? live[0] ?? cps.find(first) ?? cps[0];
    }

    /* For a gateway that replaces a control plane: another control
     * plane of the same cluster that is in contact, which it can join
     * instead of creating the cluster again. */
    rejoin_via (box) {
        const old = this.store.get(box.replaces);
        const uuid = old?.onboard?.cluster?.uuid;
        if (!uuid) return undefined;
        return this.control_planes(uuid)
            .find(b => b.id != old.id && b.id != box.id && this.online(b));
    }

    /* The K3s settings a cluster was created with, which a gateway that
     * joins it as a control plane must match. */
    cluster_k3s (uuid, boxes = this.store.list()) {
        return this.control_planes(uuid, boxes)
            .map(b => b.onboard.k3s).find(Boolean) ?? {};
    }

    /* The update times of a cluster's control plane gateways, those in
     * service and those onboarding now, leaving out the gateways named
     * in `except`. */
    update_times (uuid, except = [], boxes = this.store.list()) {
        return boxes.filter(b => !except.includes(b.id)
            && [State.Onboarded, State.Onboarding].includes(b.state)
            && is_control_plane(b) && b.onboard?.cluster?.uuid == uuid)
            .map(update_time_of);
    }

    /* Choose the time a gateway being onboarded installs updates, and
     * keep it in its settings. A time the person gave wins. Otherwise a
     * control plane keeps the time it has if no other control plane of
     * its cluster is within half an hour of it, and takes the first
     * clear time if one is. A worker keeps its time, or 04:00. */
    choose_update_time (box, given, uuid, control_plane) {
        if (fixed_update_time(box)) {
            box.settings = { ...box.settings, update_time: DEFAULT_UPDATE_TIME };
            return DEFAULT_UPDATE_TIME;
        }
        const have = box.settings?.update_time ?? "";
        const time = given
            || (control_plane && uuid
                ? free_update_time(this.update_times(uuid, [box.id, box.replaces]), have)
                : have || DEFAULT_UPDATE_TIME);
        box.settings = { ...box.settings, update_time: time };
        return time;
    }

    /* The northbound address of a gateway, for K3s to reach. */
    k3s_url (server) {
        const north = server.report?.nics
            ?.find(n => n.name == server.report.north);
        const address = north?.ipv4?.split("/")[0];
        if (!address)
            throw new DepotError(409,
                `${server.report?.hostname ?? "That gateway"} has not reported its northbound address.`);
        return `https://${address}:6443`;
    }

    list () {
        /* A scout that went away before anyone approved it is gone for
         * good, because the next boot makes a new id. */
        for (const box of this.store.list()) {
            if (box.state == State.Pending
                && Date.now() - box.last_seen > PENDING_EXPIRY)
                this.store.remove(box.id);
        }
        return this.store.list()
            .sort((a, b) => b.first_seen - a.first_seen)
            .map(b => this.view(b));
    }

    /* The edge clusters in Factory+. Each says which gateway on the
     * list, if any, another gateway would join (one of its control
     * planes, preferring one in contact), and how many control plane
     * gateways it has. A cluster with a depot control plane was created
     * with embedded etcd, so it can take more control planes, and
     * `update_time` is the time a new one would install updates. */
    async list_clusters () {
        const boxes = this.store.list();
        return (await this.clusters.list()).map(cluster => {
            const cps = this.control_planes(cluster.uuid, boxes);
            return {
                ...cluster,
                gateway:        this.join_server(cluster.uuid, boxes)?.id,
                control_planes: cps.length,
                etcd:           cps.length > 0,
                update_time:    free_update_time(
                    this.update_times(cluster.uuid, [], boxes)),
            };
        });
    }

    /* The hosts of an edge cluster, for a person choosing which one a
     * new gateway takes the place of. Each says whether a gateway of
     * this depot is that host already, or has been approved to take
     * its place. */
    async cluster_hosts (uuid) {
        const cluster = await this.clusters.hosts_of(uuid);
        if (!cluster) throw new DepotError(404, "No such edge cluster.");
        const boxes = this.store.list();
        for (const h of cluster.hosts) {
            const gw = boxes.find(b => b.state != State.Replaced
                && b.onboard?.cluster?.uuid == uuid
                && b.report?.hostname == h.hostname);
            h.gateway = gw?.id;
            /* A gateway that is not reporting yet still has its role. */
            if (gw?.state == State.Onboarded && is_control_plane(gw))
                h.control_plane = true;
            h.taken_by = this.taker(uuid, h.hostname, boxes)?.id;
        }
        return cluster;
    }

    /* The gateway approved to take the place of a host, if any. One
     * whose install failed, or that ended up replaced, has let go. */
    taker (cluster, hostname, boxes = this.store.list()) {
        return boxes.find(b => b.takes_over?.cluster?.uuid == cluster
            && b.takes_over.host == hostname
            && b.state != State.Replaced && !b.install_failed);
    }

    get (id) {
        const box = this.store.get(id);
        if (!box) throw new DepotError(404, "No such gateway.");
        return box;
    }

    /* The gateway a new one is taking the place of, if that is
     * allowed. */
    replaceable (id) {
        const old = this.get(id);
        if (!is_control_plane(old) || !old.onboard?.cluster?.uuid
            || ![State.Onboarded, State.Failed].includes(old.state))
            throw new DepotError(409,
                "Only a control plane gateway can be replaced.");
        if (old.replaced_by)
            throw new DepotError(409, "Another gateway already replaced that one.");
        return old;
    }

    /* Check a choice of host to take the place of, and return what the
     * gateway's record keeps of it. */
    async host_to_take (want) {
        const uuid = String(want?.cluster ?? "");
        const host = String(want?.host ?? "");
        const cluster = await this.clusters.hosts_of(uuid);
        if (!cluster) throw new DepotError(400, "Choose an edge cluster.");
        const h = cluster.hosts.find(x => x.hostname == host);
        if (!h) throw new DepotError(400,
            `${cluster.name} has no host called ${host || "that"}.`);

        const boxes = this.store.list();
        if (boxes.some(b => b.state != State.Replaced
                && b.onboard?.cluster?.uuid == uuid
                && b.report?.hostname == host))
            throw new DepotError(409,
                `${host} is a Gateway Depot gateway. Choose it as the gateway this one replaces instead.`);
        if (this.taker(uuid, host, boxes))
            throw new DepotError(409,
                `Another gateway is already taking the place of ${host}.`);

        return {
            cluster:        { uuid, name: cluster.name },
            host,
            control_plane:  h.control_plane,
        };
    }

    async approve (id, body, who) {
        const box = this.get(id);
        if (box.state != State.Pending)
            throw new DepotError(409, "This gateway is not waiting for approval.");

        const nics = box.inventory.nics.map(n => n.mac);
        const disks = box.inventory.disks.map(d => d.path);
        const s = {
            north_mac:  String(body.north_mac ?? "").toLowerCase(),
            south_mac:  String(body.south_mac ?? "").toLowerCase(),
            south_addr: String(body.south_addr ?? "").trim(),
            disk:       String(body.disk ?? ""),
            admin_user: String(body.admin_user ?? "").trim(),
            ssh_keys:   String(body.ssh_keys ?? "").split("\n")
                .map(l => l.trim()).filter(Boolean),
            label:      String(body.label ?? "").trim().slice(0, 80),
            has_ca:     this.has_ca,
            ...this.defaults,
        };
        /* The default admin user is a default, not an override. */
        if (body.admin_user) s.admin_user = String(body.admin_user).trim();
        /* Only a DHCP southbound port has DNS servers to offer. */
        s.south_dns = !!s.south_mac && s.south_addr == "dhcp" && body.south_dns === true;
        /* Time servers for this gateway alone, or the depot's. */
        const ntp = server_list(body.ntp_servers);
        s.ntp_servers = ntp.length ? ntp : [...(this.defaults.ntp_servers ?? [])];
        /* K3s registers the northbound address unless someone chose
         * the southbound port. */
        s.node_ip_port = body.node_ip_port == "south" ? "south" : "north";
        s.firewall_rules = firewall_rules(body.firewall_rules);

        if (!nics.includes(s.north_mac))
            throw new DepotError(400, "Choose which port is northbound.");
        if (s.south_mac && !nics.includes(s.south_mac))
            throw new DepotError(400,
                "The southbound port is not a port on this gateway.");
        if (s.south_mac == s.north_mac)
            throw new DepotError(400,
                "The northbound and southbound ports must be different.");
        if (s.south_mac && s.south_addr != "dhcp"
            && !/^\d+(\.\d+){3}\/\d+$/.test(s.south_addr))
            throw new DepotError(400,
                "Give the southbound address as an address with a prefix length, such as 192.168.1.200/24, or the word dhcp.");
        if (!disks.includes(s.disk))
            throw new DepotError(400, "Choose the disk to install on.");
        if (!/^[a-z][a-z0-9_-]{0,30}$/.test(s.admin_user))
            throw new DepotError(400,
                "The admin username must be lowercase letters, digits, - or _.");
        if (s.ssh_keys.some(k => !/^(ssh-|ecdsa-|sk-)\S+ \S+/.test(k)))
            throw new DepotError(400, "One of the SSH keys is not a public key.");
        if (s.node_ip_port == "south" && !s.south_mac)
            throw new DepotError(400,
                "K3s can only take its node address from the southbound port if there is one.");
        if (ntp.length > MAX_NTP)
            throw new DepotError(400, `Give at most ${MAX_NTP} time servers.`);
        if (!ntp.every(valid_server))
            throw new DepotError(400,
                "Give each time server as a host name or an IP address.");

        /* A replacement takes over the dead gateway's edge cluster. It
         * can take its hostname as well, which is what keeps the devices
         * deployed to the old gateway running on the new one, because
         * ACS pins each deployment to a hostname. */
        let replaces, takes_over;
        if (body.replaces && body.takes_over)
            throw new DepotError(400,
                "A gateway replaces another gateway or takes the place of a host, not both.");
        if (body.replaces) {
            const old = this.replaceable(String(body.replaces));
            replaces = old.id;
            if (body.keep_hostname !== false && old.report?.hostname)
                s.hostname = old.report.hostname;
            /* It takes the old gateway's turn for updates. */
            if (old.settings?.update_time)
                s.update_time = old.settings.update_time;
        }
        /* A gateway can also take the place of a host in an edge
         * cluster that this depot did not build, so that clusters set
         * up another way can move onto depot gateways. */
        if (body.takes_over) {
            takes_over = await this.host_to_take(body.takes_over);
            if (body.keep_hostname !== false)
                s.hostname = takes_over.host;
        }

        /* Fail now, not 15 minutes into the install. */
        this.payload.k3s_for(box.inventory.arch);

        const password = random_password();
        const approved = {
            ...box,
            password_hash:  hash_password(password),
            settings:       s,
            replaces,
            takes_over,
            state:          State.Approved,
            approved_by:    who,
            approved_at:    Date.now(),
        };
        /* From here on the gateway is on record in the ConfigDB. If the
         * ConfigDB will not take it, the gateway stays waiting. */
        await this.store.create(approved);
        this.log("%s approved gateway %s (serial %s)%s", who, box.id,
            box.inventory.serial, replaces ? `, replacing ${replaces}`
                : takes_over ? `, taking the place of ${takes_over.host}` : "");

        /* The only time the password leaves this service. */
        return {
            gateway:    this.view(approved),
            admin_user: s.admin_user,
            password,
        };
    }

    /* Start onboarding. Everything that can be checked is checked
     * before this returns, so mistakes come back as errors on the form.
     * The slow part then carries on by itself, and the Admin UI follows
     * it through the gateway's state. */
    async onboard (id, body, who) {
        const box = this.get(id);
        if (![State.Ready, State.Failed].includes(box.state)
            || box.install_failed)
            throw new DepotError(409, "This gateway is not ready for onboarding.");
        if (Date.now() - box.last_seen > ONLINE)
            throw new DepotError(409,
                "This gateway is not in contact. Power it on and wait until it is in contact.");
        if (box.update_change && !box.update_change.error)
            throw new DepotError(409,
                "The update time of this gateway is being changed. Wait until it has changed.");

        const mode = body.mode == "join" ? "join" : "create";
        const role = mode == "create" ? "control-plane"
            : String(body.role ?? "worker");
        if (!ROLES.includes(role))
            throw new DepotError(400, "Choose to join as a worker or as a control plane.");
        const ob = { mode, role, by: who, started: Date.now() };
        /* The K3s settings only apply to the gateway that creates the
         * cluster. */
        const k3s = mode == "create" ? k3s_options(body) : {};
        const given = update_time(body.update_time);
        if (fixed_update_time(box) && given && given != DEFAULT_UPDATE_TIME)
            throw new DepotError(409, FIXED_UPDATE_TIME);
        let work;

        if (mode == "join" && body.server) {
            /* Join the cluster of another gateway on the list. That
             * gateway makes a join token when asked, so nobody has to
             * copy one by hand. */
            const server = this.get(String(body.server));
            if (server.state != State.Onboarded || !is_control_plane(server))
                throw new DepotError(409,
                    "Choose a gateway that runs its cluster's control plane.");
            const want = box.takes_over?.cluster;
            if (want && server.onboard.cluster?.uuid != want.uuid)
                throw new DepotError(409,
                    `This gateway takes the place of a host in ${want.name}, so it must join that cluster.`);
            const name = server.report?.hostname ?? "That gateway";
            if (Date.now() - server.last_seen > ONLINE)
                throw new DepotError(409,
                    `${name} is not in contact, so it cannot make a join token.`);
            const k3s_url = this.k3s_url(server);
            const uuid = server.onboard.cluster?.uuid;
            ob.server = server.id;
            ob.cluster = server.onboard.cluster;
            /* A control plane must match the settings the cluster was
             * created with. */
            if (role == "control-plane") ob.k3s = this.cluster_k3s(uuid);
            this.choose_update_time(box, given, uuid, role == "control-plane");
            work = () => this.join_with_server(box, server, k3s_url, role, ob.k3s);
        }
        else if (mode == "join") {
            /* A cluster this service did not build. It may not keep its
             * datastore in etcd, so only workers join it. */
            if (role == "control-plane")
                throw new DepotError(409,
                    "Only a cluster the Gateway Depot created can take a gateway as a control plane.");
            if (!/^https:\/\/\S+$/.test(body.k3s_url ?? "") || !body.k3s_token)
                throw new DepotError(400,
                    "Choose the gateway to join, or give the cluster's address (https://host:6443) and its join token.");
            const job = { type: "onboard", mode,
                k3s_url: body.k3s_url, k3s_token: body.k3s_token,
                update_time: this.choose_update_time(box, given) };
            work = async () => {
                this.step(box, "Waiting for the gateway to join the cluster");
                await this.run_job(box, job, 30 * 60 * 1000);
                this.finish_onboard(box, true);
            };
        }
        else {
            /* A gateway that takes over a cluster gets that cluster's
             * sealing keys, so the secrets already sealed for it can
             * still be opened. */
            const keys = parse_sealing_keys(body.sealing_key);
            if (keys.length && !box.replaces && !box.takes_over)
                throw new DepotError(400,
                    "Sealing keys are only for a gateway that takes over an existing cluster.");

            let cluster;
            const via = box.replaces && this.rejoin_via(box);
            if (via) {
                /* The cluster has other control planes and one is in
                 * contact, so the cluster is still running: join it as
                 * a control plane. Its sealing keys are still in it. */
                if (keys.length)
                    throw new DepotError(400,
                        `This gateway rejoins its cluster through ${via.report?.hostname ?? "another control plane"}. The cluster still has its sealing keys. Leave the sealing key file out.`);
                const old = this.get(box.replaces);
                const k3s_url = this.k3s_url(via);
                ob.mode = "join";
                ob.role = "control-plane";
                ob.server = via.id;
                ob.cluster = old.onboard.cluster;
                ob.k3s = this.cluster_k3s(ob.cluster.uuid);
                this.choose_update_time(box, given, ob.cluster.uuid, true);
                box.onboard = { ...ob, step: "Starting" };
                box.state = State.Onboarding;
                this.store.put(box);
                this.rejoin(box, old, via, k3s_url, ob.k3s).catch(err => {
                    this.log("Onboarding %s failed: %s", box.id, err.message);
                    box.state = State.Failed;
                    box.onboard = { ...box.onboard, error: err.message };
                    this.store.put(box);
                });
                return { gateway: this.view(box) };
            }
            if (box.replaces) {
                cluster = this.get(box.replaces).onboard.cluster;
            }
            else if (box.takes_over) {
                if (!box.takes_over.control_plane)
                    throw new DepotError(409,
                        `${box.takes_over.host} was a worker in ${box.takes_over.cluster.name}, so this gateway must join that cluster's control plane gateway.`);
                cluster = box.takes_over.cluster;
            }
            else {
                const name = String(body.cluster_name ?? "").trim();
                if (!name) throw new DepotError(400, "Give the cluster a name.");
                /* A retry reuses the cluster the first attempt made. */
                cluster = box.onboard?.cluster?.name_given == name
                    ? box.onboard.cluster
                    : { ...await this.clusters.create(name), name_given: name };
            }
            ob.cluster = cluster;
            this.choose_update_time(box, given, cluster.uuid, true);
            ob.sealing_keys = keys.length;
            ob.k3s = k3s;
            work = () => this.create_and_bootstrap(box, cluster, keys, k3s);
        }

        box.onboard = { ...ob, step: "Starting" };
        box.state = State.Onboarding;
        this.store.put(box);

        work().catch(err => {
            this.log("Onboarding %s failed: %s", box.id, err.message);
            box.state = State.Failed;
            box.onboard = { ...box.onboard, error: err.message };
            this.store.put(box);
        });
        return { gateway: this.view(box) };
    }

    step (box, text) {
        box.onboard = { ...box.onboard, step: text, error: undefined };
        this.store.put(box);
    }

    async create_and_bootstrap (box, cluster, keys = [], k3s = {}) {
        this.step(box, "Waiting for Factory+ to prepare the cluster");
        /* The token lets the gateway join without an administrator's
         * credentials. It is good for this cluster only and expires. */
        const { token, bootstrap } = await this.clusters.enrol(cluster.uuid);

        this.step(box, "The gateway is creating its cluster and joining Factory+");
        try {
            await this.run_job(box,
                { type: "onboard", mode: "create", k3s,
                    bootstrap_url: bootstrap, token,
                    update_time: update_time_of(box),
                    ...(keys.length ? { sealing_keys: keys } : {}) },
                45 * 60 * 1000);
        }
        finally {
            await this.clusters.unenrol(cluster.uuid);
        }
        this.finish_onboard(box, false);

        this.mark_replaced(box);

        /* The proof it worked: the edge cluster reports this gateway to
         * Factory+ as one of its hosts. */
        await this.wait_for_host(box, cluster.uuid);
    }

    mark_replaced (box) {
        const old = box.replaces && this.store.get(box.replaces);
        if (!old) return;
        old.state = State.Replaced;
        old.replaced_by = box.id;
        old.replaced_at = Date.now();
        this.store.put(old);
    }

    async join_with_server (box, server, k3s_url, role = "worker", k3s = {}) {
        const name = server.report?.hostname ?? "the first gateway";
        this.step(box, `Asking ${name} for a join token`);
        const { token } = await this.run_job(server,
            { type: "join-token", role }, 5 * 60 * 1000);
        if (!token)
            throw new DepotError(502, `${name} did not return a join token.`);

        this.step(box, role == "control-plane"
            ? `The gateway is joining the cluster of ${name} as a control plane`
            : `The gateway is joining the cluster of ${name}`);
        await this.run_job(box,
            { type: "onboard", mode: "join", role, k3s_url, k3s_token: token,
                update_time: update_time_of(box),
                ...(role == "control-plane" ? { k3s } : {}) },
            30 * 60 * 1000);
        this.finish_onboard(box, false);
        this.mark_replaced(box);
        await this.wait_for_host(box, server.onboard.cluster.uuid);
    }

    /* Replace a dead control plane of a cluster that has others. The
     * cluster still runs, so the new gateway joins it as a control
     * plane. First a control plane that is left removes the old node,
     * which takes it out of etcd as well and frees its hostname for the
     * new gateway. */
    async rejoin (box, old, via, k3s_url, k3s) {
        const host = old.report?.hostname;
        const name = via.report?.hostname ?? "another control plane";
        if (host && NODE_NAME.test(host)) {
            this.step(box, `Asking ${name} to remove ${host} from the cluster`);
            await this.run_job(via, { type: "remove-node", node: host },
                5 * 60 * 1000);
        }
        await this.join_with_server(box, via, k3s_url, "control-plane", k3s);
    }

    finish_onboard (box, reported) {
        box.state = State.Onboarded;
        box.onboarded_at = Date.now();
        box.onboard = { ...box.onboard, error: undefined, reported,
            step: reported ? "Finished"
                : "Waiting for Factory+ to see the gateway" };
        this.store.put(box);
        this.log("Gateway %s is onboarded", box.id);
    }

    async wait_for_host (box, cluster_uuid) {
        const end = Date.now() + 45 * 60 * 1000;
        while (Date.now() < end) {
            await timers.setTimeout(this.poll, undefined, { ref: false });
            const now = this.store.get(box.id);
            if (!now || now.state != State.Onboarded) return;
            const clusters = await this.clusters.list().catch(() => []);
            const hosts = clusters.find(c => c.uuid == cluster_uuid)?.hosts ?? [];
            if (hosts.includes(now.report?.hostname)) {
                now.onboard = { ...now.onboard, reported: true,
                    step: "Factory+ can see the gateway" };
                this.store.put(now);
                this.log("Factory+ lists %s as a host of its edge cluster",
                    now.report.hostname);
                return;
            }
        }
    }

    /* Move the time an installed gateway installs updates. A gateway
     * that has not collected its settings yet takes the new time with
     * them. One that is installed is sent a job, and keeps its old time
     * until it says it has moved. This returns at once; the gateway's
     * update_change says how the move is going, as onboard says how
     * onboarding is going. */
    set_update_time (id, body, who) {
        const box = this.get(id);
        const time = update_time(body.update_time);
        if (!time) throw new DepotError(400, "Give the update time.");

        if (box.state == State.Approved) {
            box.settings = { ...box.settings, update_time: time };
            this.store.put(box);
            this.log("%s set the update time of %s to %s", who, box.id, time);
            return { gateway: this.view(box) };
        }
        if (![State.Ready, State.Onboarded].includes(box.state))
            throw new DepotError(409,
                "The update time can be changed once the gateway is ready to onboard.");
        if (fixed_update_time(box))
            throw new DepotError(409, FIXED_UPDATE_TIME);
        if (box.update_change && !box.update_change.error)
            throw new DepotError(409, "The update time of this gateway is already being changed.");
        if (!this.online(box))
            throw new DepotError(409,
                "This gateway is not in contact, so its update time cannot be changed.");

        box.update_change = { to: time, by: who, started: Date.now() };
        this.store.put(box);
        this.log("%s is moving the update time of %s to %s", who, box.id, time);
        this.run_job(box, { type: "update-time", update_time: time }, 10 * 60 * 1000)
            .then(() => {
                box.settings = { ...box.settings, update_time: time };
                delete box.update_change;
                this.store.put(box);
            })
            .catch(err => {
                this.log("Moving the update time of %s failed: %s", box.id, err.message);
                /* A gateway installed before this job existed says it
                 * does not know it. */
                const error = /does not know the job type/.test(err.message)
                    ? FIXED_UPDATE_TIME : err.message;
                box.update_change = { ...box.update_change, error };
                this.store.put(box);
            });
        return { gateway: this.view(box) };
    }

    async forget (id, who) {
        const box = this.get(id);
        if (box.state == State.Onboarding)
            throw new DepotError(409,
                "Onboarding of this gateway is in progress. Wait until it finishes.");
        this.jobs.delete(box.id);
        this.running.delete(box.id);
        await this.store.remove(box.id);
        this.log("%s removed gateway %s from the list", who, box.id);
    }
}
