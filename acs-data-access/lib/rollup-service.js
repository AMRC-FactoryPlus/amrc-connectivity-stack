/*
 * ACS Data Access Service
 * Rollups: provisioning, backfill, repair and catch-up of the minute
 * rollups.
 *
 * This is the coverage summary's machinery (coverage-service.js) with
 * the rollups' bucket, task and chunks. On every start Data Access
 * makes sure the rollup bucket exists with the raw bucket's retention,
 * and that the InfluxDB task runs the Flux this image ships. It then
 * backfills the rollups from today backwards, an hour of raw data per
 * query, and repairs the last few days once a day. The repair also
 * looks for late data in older days. It reads the task's
 * runs every minute to learn how far the rollups reach, and rolls up
 * itself any stretch the task missed. Everything runs in the
 * background: reads use raw data wherever the rollups are not ready.
 */

import { Coverage } from "./coverage-service.js";
import {
    ROLLUP_DEFAULTS,
    task_script, chunk_script, check_script, check_chunks, late_hours, written_minutes, state_query, state_lines,
    parse_state, fresh_state, needs_rebuild, merge_state, advance, pieces,
    floor_minute, ceil_minute, rollup_shard_seconds,
} from "./rollup.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const env_bool = (v, dflt) =>
    v == null || v === "" ? dflt : !/^(false|0|no|off)$/i.test(String(v));
const env_num = (v, dflt) =>
    v == null || v === "" || isNaN(Number(v)) ? dflt : Number(v);

const iso = t => t == null || !Number.isFinite(t) ? null : new Date(t).toISOString();


/** Runs jobs one at a time. The rollups of every store share one, so
 * their background reads together hold at most half of one InfluxDB
 * query slot. */
export class Lane {
    constructor () {
        this.tail = Promise.resolve();
    }

    run (fn) {
        const out = this.tail.then(fn);
        this.tail = out.then(() => {}, () => {});
        return out;
    }
}


export class Rollup extends Coverage {
    /**
     * As Coverage, and:
     * @param opts.lane The Lane that the rollups of every store share.
     * @param opts.env Settings, usually process.env. See the docs for
     *   the ROLLUP_* variables.
     */
    constructor (opts) {
        super(opts);
        this.lane = opts.lane ?? new Lane();
        /* Serialises marker writes, so a merge always sees the last. */
        this.marker_chain = Promise.resolve();
        this.filling = null;
    }

    configure (opts) {
        const env = opts.env ?? {};
        const suffix = opts.suffix ?? "";
        this.log = opts.debug.bound(suffix ? `rollup-${suffix}` : "rollup");
        this.label = "Rollup";
        this.repair_hour = ROLLUP_DEFAULTS.repair_hour;
        this.refresh_ms = ROLLUP_DEFAULTS.refresh_ms;
        this.gap_ms = ROLLUP_DEFAULTS.gap_ms;

        this.enabled = env_bool(env.ROLLUP_ENABLED, true);
        /* Reads use the rollups only where they are complete. false
         * keeps the rollups up to date but reads raw data. */
        this.reads = env_bool(env.ROLLUP_READS, true);
        this.bucket = (env.ROLLUP_BUCKET || ROLLUP_DEFAULTS.bucket)
            + (suffix ? `_${suffix}` : "");
        this.task_name = (env.ROLLUP_TASK || ROLLUP_DEFAULTS.task)
            + (suffix ? `-${suffix}` : "");
        this.recount_minutes = env_num(env.ROLLUP_RECOUNT_MINUTES, ROLLUP_DEFAULTS.recount_minutes);
        this.recount_hours = env_num(env.ROLLUP_RECOUNT_HOURS, ROLLUP_DEFAULTS.recount_hours);
        this.backfill_enabled = env_bool(env.ROLLUP_BACKFILL, true);
        this.backfill_from = env.ROLLUP_BACKFILL_FROM
            ? Date.parse(env.ROLLUP_BACKFILL_FROM) : null;
        if (Number.isNaN(this.backfill_from)) {
            this.log("Ignoring ROLLUP_BACKFILL_FROM: not a date");
            this.backfill_from = null;
        }
        this.empty_days = env_num(env.ROLLUP_BACKFILL_EMPTY_DAYS, ROLLUP_DEFAULTS.empty_days);
        if (!(this.empty_days >= 1)) {
            this.log("Ignoring ROLLUP_BACKFILL_EMPTY_DAYS: must be at least 1");
            this.empty_days = ROLLUP_DEFAULTS.empty_days;
        }
        this.timeout_ms = env_num(env.ROLLUP_TIMEOUT_MS, ROLLUP_DEFAULTS.timeout_ms);
        /* A day is 24 or 25 hour queries; give up on it after this. */
        this.chunk_deadline_ms = 30 * this.timeout_ms;
        this.pause_ms = env_num(env.ROLLUP_PAUSE_MS, ROLLUP_DEFAULTS.pause_ms);
        this.repair_days = env_num(env.ROLLUP_REPAIR_DAYS, ROLLUP_DEFAULTS.repair_days);
        this.rebuild = env.ROLLUP_REBUILD ?? "";
        this.min_time = env.ROLLUP_MIN_TIME
            ? Date.parse(env.ROLLUP_MIN_TIME) : ROLLUP_DEFAULTS.min_time;
        if (Number.isNaN(this.min_time)) {
            this.log("Ignoring ROLLUP_MIN_TIME: not a date");
            this.min_time = ROLLUP_DEFAULTS.min_time;
        }
        this.retention_seconds = null;
    }

    task_flux () {
        return task_script({
            raw_bucket: this.raw_bucket, bucket: this.bucket, org: this.org,
            task: this.task_name,
            recount_minutes: this.recount_minutes, recount_hours: this.recount_hours,
        });
    }

    task_description () {
        return "ACS minute rollups. Managed by Data Access: edits are replaced on restart.";
    }

    /** Creates the rollup bucket with the raw bucket's retention, or
     * gives an existing one the raw bucket's retention if it has
     * changed. The raw bucket must exist. */
    async ensure_bucket (org_id) {
        const { admin } = this;
        const raw = await admin.find_bucket(org_id, this.raw_bucket);
        if (!raw) throw new Error(`Raw bucket ${this.raw_bucket} does not exist yet`);
        const every = Number(raw.retentionRules?.[0]?.everySeconds ?? 0) || 0;
        const shard = rollup_shard_seconds(every);
        this.retention_seconds = every;

        const bucket = await admin.find_bucket(org_id, this.bucket);
        if (!bucket) {
            this.log("Creating bucket %s with retention %ds", this.bucket, every);
            return admin.create_bucket(org_id, this.bucket, shard,
                "Minute sums and counts per raw series (ACS Data Access).", every);
        }
        const now = Number(bucket.retentionRules?.[0]?.everySeconds ?? 0) || 0;
        if (now != every) {
            this.log("Setting the retention of %s to %ds, as %s", this.bucket, every, this.raw_bucket);
            await admin.update_bucket(bucket.id, every, shard);
        }
        return bucket;
    }

    async read_marker () {
        return parse_state(await this.rows(state_query({ bucket: this.bucket })));
    }

    /** Writes the marker, merged with the one held, one write at a
     * time. */
    write_marker (state) {
        const run = this.marker_chain.then(async () => {
            const next = merge_state(this.marker, state);
            await this.admin.write(this.ids.org_id, this.bucket, state_lines(next, this.now()));
            this.marker = next;
            return next;
        });
        this.marker_chain = run.then(() => {}, () => {});
        return run;
    }

    fresh_marker () {
        return fresh_state(this.now(), this.rebuild);
    }

    stale_marker (state) {
        return needs_rebuild(state, this.rebuild);
    }

    /** The oldest time the rollup bucket takes, with an hour to spare
     * for the time a query takes. InfluxDB fails a whole query that
     * writes a point older than the retention. */
    oldest_kept () {
        const s = this.retention_seconds;
        return s ? ceil_minute(this.now() - s * 1000 + HOUR) : -Infinity;
    }

    floor () {
        return Math.max(super.floor(), this.oldest_kept());
    }

    /** Runs a query through the shared lane. The lane is held for a
     * pause after it at least as long as the query took, so the rollups
     * of every store together use at most half of one query slot. */
    paced (script, deadline) {
        return this.lane.run(async () => {
            if (this.stopped) throw new Error("stopped");
            const t0 = this.now();
            const rows = await this.rows(script(), { deadline });
            await this.sleep(Math.max(this.pause_ms, this.now() - t0), this.stopping.signal);
            return rows;
        });
    }

    /** Rolls up [start, stop) an hour of raw data per query, leaving
     * out what the bucket no longer keeps.
     * @returns The number of series minutes written. */
    async roll ([start, stop], deadline = Infinity, after = null) {
        let minutes = 0;
        for (const piece of pieces([start, stop], HOUR)) {
            if (this.stopped) throw new Error("stopped");
            if (piece[1] > this.oldest_kept())
                minutes += written_minutes(await this.paced(() => chunk_script({
                    raw_bucket: this.raw_bucket, bucket: this.bucket, org: this.org,
                    start: Math.min(Math.max(piece[0], this.oldest_kept()), piece[1] - MINUTE),
                    stop: piece[1],
                }), deadline));
            if (after) await after(piece);
        }
        return minutes;
    }

    /** Rolls up one local day for the backfill or the repair. The
     * current day stops at the last closed minute: the task rolls up
     * the minutes after it.
     * @returns The number of series minutes written. */
    run_chunk ({ start, stop: day_end }) {
        const stop = Math.min(day_end, floor_minute(this.now()));
        if (start >= stop) return Promise.resolve(0);
        return this.roll([start, stop], this.now() + this.chunk_deadline_ms);
    }

    /** Rolls up the last repair_days full days again, then the hours of
     * older days that late data has landed in since: see check_chunks.
     * A day that fails waits for its next check. */
    async repair () {
        await super.repair();
        const days = check_chunks(this.now(), {
            repair_days: this.repair_days, check_days: ROLLUP_DEFAULTS.check_days,
            from: Math.max(this.marker?.backfilled_to ?? Infinity, this.oldest_kept()),
        });
        for (const { start, stop } of days) {
            if (this.stopped) return;
            const deadline = this.now() + this.chunk_deadline_ms;
            try {
                const late = late_hours(await this.paced(() => check_script({
                    raw_bucket: this.raw_bucket, bucket: this.bucket, start, stop,
                }), deadline));
                for (const h of late) await this.roll([h, h + HOUR], deadline);
                if (late.length)
                    this.log("Rolled up %d hours of late data in the day from %s",
                        late.length, iso(start));
            }
            catch (err) {
                if (this.stopped) return;
                this.log("Looking for late data in the day from %s failed: %s",
                    iso(start), err.message);
            }
        }
    }

    /* roll() paces each query; between days only the fixed pause. */
    async pause () {
        if (this.stopped) return;
        await this.sleep(this.pause_ms, this.stopping.signal);
    }

    /** Re-reads the marker and the task's runs, and moves `rolled_to`
     * on over the runs that joined it. A stretch the task missed, too
     * old for its hourly recount, is rolled up here. */
    async refresh () {
        if (!this.marker) this.marker = await this.read_marker();
        if (!this.ids?.task_id) return;

        const now = this.now();
        const runs = await this.admin.task_runs(this.ids.task_id,
            now - (this.recount_hours + 1) * HOUR, 500);
        const latest = runs
            .slice()
            .sort((a, b) => Date.parse(b.scheduledFor) - Date.parse(a.scheduledFor))[0];
        this.task_info = {
            ...this.task_info,
            last_run: latest ? {
                status: latest.status,
                scheduledFor: latest.scheduledFor,
                finishedAt: latest.finishedAt ?? null,
            } : null,
        };

        const held = this.marker;
        if (!held) return;
        const { rolled_to, gap } = advance(held.rolled_to, runs, {
            recount_minutes: this.recount_minutes,
            recount_hours: this.recount_hours,
            gap_ms: this.gap_ms,
        }, now);
        if (rolled_to > held.rolled_to)
            await this.write_marker({ ...this.marker, rolled_to });
        if (gap && !this.filling) this.filling = this.fill_gap(gap);
    }

    /** Rolls up a stretch the task missed, an hour at a time, moving
     * `rolled_to` on after each hour. Never throws. */
    fill_gap ([a, b]) {
        this.log("Rolling up %s to %s, which the rollup task missed", iso(a), iso(b));
        const after = async ([, stop]) => {
            const m = this.marker;
            if (m && m.rolled_to >= a && stop > m.rolled_to)
                await this.write_marker({ ...m, rolled_to: stop });
        };
        return this.roll([a, b], Infinity, after)
            .then(() => { this.last_error = null; },
                err => {
                    if (this.stopped) return;
                    this.last_error = "catch_up_failed";
                    this.log_failure("catch-up", err);
                })
            .finally(() => { this.filling = null; });
    }

    /** Where the rollups start. As Coverage#covered_from. */
    covered_from () {
        const m = this.marker;
        if (m.complete && m.backfilled_to <= this.floor()) return -Infinity;
        return m.backfilled_to;
    }

    /** What the read path may take from the rollups, or null if reads
     * are off or nothing is rolled up yet.
     * @returns {covered_from, rolled_to} in ms. */
    read_state () {
        if (!this.enabled || !this.reads || !this.ids || !this.marker) return null;
        const covered_from = this.covered_from();
        const rolled_to = this.marker.rolled_to;
        if (!(covered_from < rolled_to)) return null;
        return { covered_from, rolled_to };
    }

    reached () {
        return iso(this.marker?.rolled_to);
    }

    /** Whether the rollups end more than 30 minutes ago. */
    stale () {
        const m = this.marker;
        return m == null || this.now() - m.rolled_to > 30 * MINUTE;
    }

    /** The state for GET /v1/rollup/status. `error` is a code; the log
     * has the detail.
     * @param detail Whether to include the bucket bounds and the task.
     *   They describe data across all devices. */
    status ({ detail = true } = {}) {
        const m = this.marker;
        const out = {
            enabled: this.enabled,
            reads: this.enabled && this.reads,
            ready: this.read_state() != null,
            stale: this.enabled && this.ids ? this.stale() : null,
            error: this.last_error,
        };
        if (!detail) return out;
        return {
            ...out,
            bucket: this.bucket,
            rawBucket: this.raw_bucket,
            retentionSeconds: this.retention_seconds,
            task: this.task_info ? { name: this.task_name, ...this.task_info } : null,
            rolledFrom: m ? iso(this.covered_from()) : null,
            rolledTo: iso(m?.rolled_to),
            recountMinutes: this.recount_minutes,
            recountHours: this.recount_hours,
            repairDays: this.repair_days,
            backfillEmptyDays: this.empty_days,
            minTime: iso(this.min_time),
            backfill: m ? {
                complete: m.complete,
                backfilledTo: iso(m.backfilled_to),
                upper: iso(m.upper),
                oldestData: iso(m.oldest_data),
            } : null,
        };
    }
}
