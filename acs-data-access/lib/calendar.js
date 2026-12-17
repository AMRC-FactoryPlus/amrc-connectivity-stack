/*
 * ACS Data Access Service
 * Calendar: local days and weeks in the site's time zone.
 *
 * Series steps of 1d and 1w, the coverage summary's days and the daily
 * repair follow the calendar of one time zone, CALENDAR_TIME_ZONE
 * (default Europe/London). This module works out where local days and
 * weeks start, finds the zone's clock changes, and splits a time range
 * into parts that each have one UTC offset, so InfluxDB can make the
 * windows in UTC (see Calendar#segments). It does no I/O.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** The zone when CALENDAR_TIME_ZONE is not set. */
export const DEFAULT_TIME_ZONE = "Europe/London";

const WEEKDAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/* Flux windows count from the Unix epoch, a Thursday, so Monday
 * midnight UTC is 4 days into a week window. */
const WEEK_BASE = 4 * DAY;

/* UTC offsets run from -12h to +14h, so local midnight of a date is
 * within this much of the same wall time read as UTC. */
const EARLIEST = -14 * HOUR;
const LATEST = 12 * HOUR;

const mod = (a, n) => ((a % n) + n) % n;

/** A Flux duration literal for a whole number of seconds, such as
 * `3d23h` or `0s`. */
export function flux_duration(ms) {
    let s = Math.round(ms / SECOND);
    if (s == 0) return "0s";
    const out = [];
    for (const [unit, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]]) {
        const n = Math.floor(s / size);
        if (n) out.push(`${n}${unit}`);
        s -= n * size;
    }
    return out.join("");
}

export class Calendar {
    /**
     * @param opts.zone An IANA time zone name, such as "Europe/London".
     * @throws RangeError if the name is not a time zone.
     */
    constructor (opts) {
        const zone = opts.zone;
        if (typeof zone != "string" || zone == "")
            throw new RangeError("The calendar time zone must be a time zone name");
        this.zone = zone;
        /* Throws RangeError for an unknown zone. */
        this.format = new Intl.DateTimeFormat("en-GB", {
            timeZone: zone,
            hourCycle: "h23",
            year: "numeric", month: "numeric", day: "numeric",
            hour: "numeric", minute: "numeric", second: "numeric",
            weekday: "short",
        });
        /* UTC year => sorted clock change instants in that year. */
        this.changes = new Map();
        /* Local date (as a UTC wall time) => the instant it starts. */
        this.starts = new Map();
    }

    /** The local date and time at instant t. Weekday 0 is Monday. */
    parts (t) {
        const p = {};
        for (const { type, value } of this.format.formatToParts(new Date(t)))
            p[type] = value;
        return {
            y: +p.year, m: +p.month, d: +p.day,
            H: +p.hour, M: +p.minute, S: +p.second,
            wd: WEEKDAY[p.weekday],
        };
    }

    /** The zone's offset from UTC at instant t, in ms. */
    offset (t) {
        const p = this.parts(t);
        const wall = Date.UTC(p.y, p.m - 1, p.d, p.H, p.M, p.S);
        return wall - Math.floor(t / SECOND) * SECOND;
    }

    /* The clock changes in one UTC year, found by reading the offset
     * every hour and narrowing each change down to the second. No zone
     * changes its clocks twice within an hour. Kept for the process. */
    year_changes (year) {
        const cached = this.changes.get(year);
        if (cached) return cached;

        const out = [];
        const end = Date.UTC(year + 1, 0, 1);
        let t = Date.UTC(year, 0, 1);
        let before = this.offset(t - SECOND);
        /* A change exactly at the start of the year. */
        if (this.offset(t) != before) {
            out.push(t);
            before = this.offset(t);
        }
        for (; t < end; t += HOUR) {
            const next = Math.min(t + HOUR, end);
            const after = this.offset(next);
            if (after == before) continue;
            /* The first second in (t, next] with the new offset. */
            let lo = t / SECOND, hi = next / SECOND;
            while (hi - lo > 1) {
                const mid = Math.floor((lo + hi) / 2);
                if (this.offset(mid * SECOND) == before) lo = mid;
                else hi = mid;
            }
            if (hi * SECOND < end) out.push(hi * SECOND);
            before = after;
        }
        this.changes.set(year, out);
        return out;
    }

    /** The instants in (from, to) at which the zone's offset changes,
     * in order. */
    transitions (from, to) {
        const out = [];
        const first = new Date(from).getUTCFullYear();
        const last = new Date(to).getUTCFullYear();
        for (let y = first; y <= last; y++)
            for (const c of this.year_changes(y))
                if (c > from && c < to) out.push(c);
        return out;
    }

    /** The instant local date y-m-d starts: local midnight, or where
     * the clocks jumped into the date if they skipped its midnight.
     * Date.UTC normalises an out-of-range day, so d may run past the
     * month. */
    midnight (y, m, d) {
        const wall = Date.UTC(y, m - 1, d);
        const known = this.starts.get(wall);
        if (known != null) return known;
        /* About 30 years of dates; a long-running process starts again
         * rather than growing without bound. */
        if (this.starts.size > 10000) this.starts.clear();
        const start = this.find_start(wall);
        this.starts.set(wall, start);
        return start;
    }

    /* The start of the local date whose 00:00, read as UTC, is wall. */
    find_start (wall) {
        const lo = wall + EARLIEST, hi = wall + LATEST;
        const offsets = new Set([this.offset(lo)]);
        const changes = this.transitions(lo, hi);
        for (const c of changes) offsets.add(this.offset(c));

        /* Midnight read with each offset in force nearby; it is real
         * only if the zone has that offset then. The earliest wins when
         * the clocks go back over midnight. */
        let start = Infinity;
        for (const o of offsets) {
            const t = wall - o;
            if (this.offset(t) == o && t < start) start = t;
        }
        if (start < Infinity) return start;

        /* The clocks skipped midnight: the date starts at the change. */
        const date = new Date(wall);
        for (const c of changes) {
            const p = this.parts(c);
            if (p.y == date.getUTCFullYear() && p.m == date.getUTCMonth() + 1
                && p.d == date.getUTCDate())
                return c;
        }
        throw new RangeError(`No start found for ${date.toISOString().slice(0, 10)} in ${this.zone}`);
    }

    /** The start of the local day or week (from Monday) holding t. */
    bucket_start (t, every) {
        const p = this.parts(t);
        return this.midnight(p.y, p.m, every == "1w" ? p.d - p.wd : p.d);
    }

    /** The start of the local day or week after the one starting at
     * `start`. */
    next_bucket (start, every) {
        const p = this.parts(start);
        return this.midnight(p.y, p.m, p.d + (every == "1w" ? 7 : 1));
    }

    /** Splits [from, to) at the zone's clock changes, for windows that
     * InfluxDB makes in UTC.
     *
     * Within a part the offset `o` is fixed, so local wall time is UTC
     * plus `o`, and the local days that start inside the part start at
     * the UTC instants that are -o modulo a day: the boundaries of UTC
     * windows of `every: 1d, offset: (-o mod 1d)`. Weeks start on
     * Mondays, 4 days after the Thursday of the epoch, so their offset
     * is (4d - o) modulo a week. A window clipped to a part's edge lies
     * within one local day or week, and bucket_start of its start finds
     * that bucket, so adding up the rows of each bucket gives the same
     * answer as windows made in local time.
     * @param every "1d" or "1w".
     * @returns [{start, stop, offset}] in ms. offset is from 0 up to,
     *   not including, the step. */
    segments (from, to, every) {
        const period = every == "1w" ? WEEK : DAY;
        const base = every == "1w" ? WEEK_BASE : 0;
        const cuts = [from, ...this.transitions(from, to), to];
        const out = [];
        for (let i = 0; i + 1 < cuts.length; i++) {
            const [start, stop] = [cuts[i], cuts[i + 1]];
            out.push({ start, stop, offset: mod(base - this.offset(start), period) });
        }
        return out;
    }

    /** Whether the zone's offset is a whole number of hours at all
     * times from `from` to `to`. The coverage summary keeps UTC hours
     * and sums them into local days, which needs this. Reads the offset
     * twice a day, so it misses only offsets that last under 12 hours. */
    whole_hours (from = Date.UTC(2000, 0, 1), to = Date.UTC(2041, 0, 1)) {
        for (let t = from; t < to; t += DAY / 2)
            if (this.offset(t) % HOUR != 0) return false;
        return true;
    }
}

let configured = null;

/** The calendar of CALENDAR_TIME_ZONE, or Europe/London if it is not
 * set. The coverage summary needs whole-hour offsets, so a zone such as
 * Asia/Kolkata (+05:30) is refused.
 * @throws RangeError for an unknown zone or one that is not whole hours. */
export function site_calendar () {
    if (configured) return configured;
    const zone = process.env.CALENDAR_TIME_ZONE || DEFAULT_TIME_ZONE;
    const cal = new Calendar({ zone });
    if (!cal.whole_hours())
        throw new RangeError(`CALENDAR_TIME_ZONE ${zone} is not a whole number of hours from UTC`);
    configured = cal;
    return cal;
}
