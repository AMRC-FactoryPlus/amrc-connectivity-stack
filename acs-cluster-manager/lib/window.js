/*
 * ACS Cluster Manager
 * Maintenance windows for edge cluster platform steps
 * Copyright 2026 University of Sheffield AMRC
 */

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/* A cluster with no window setting steps every day between 05:00 and
 * 03:30 the next morning, UTC. That keeps clear of Gateway Depot's
 * gateways installing OS updates and rebooting at 04:00. */
export const DEFAULT_WINDOW = Object.freeze({
    days:       [...DAYS],
    start:      "05:00",
    end:        "03:30",
    timezone:   "UTC",
});

/* The window a cluster's settings give: null for any time. */
export function window_of (setting) {
    if (setting === "any") return null;
    return setting ?? DEFAULT_WINDOW;
}

const minutes = hhmm => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
};

/* The day of the week and minute of the day at `now` in a time zone. */
function local_time (now, timezone) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone:   timezone ?? "UTC",
        weekday:    "short",
        hour:       "2-digit",
        minute:     "2-digit",
        hourCycle:  "h23",
    }).formatToParts(now);
    const get = t => parts.find(p => p.type == t).value;
    return {
        day:    DAYS.indexOf(get("weekday").toLowerCase().slice(0, 3)),
        minute: Number(get("hour")) * 60 + Number(get("minute")),
    };
}

/* Whether a window is open at `now`. A window whose end is before its
 * start runs past midnight, and its `days` are the days it opens on. */
export function window_open (window, now) {
    if (!window) return true;
    const { day, minute } = local_time(now, window.timezone);
    const start = minutes(window.start);
    const end = minutes(window.end);
    const on = d => window.days.includes(DAYS[(d + 7) % 7]);

    if (start < end)
        return on(day) && minute >= start && minute < end;
    return (on(day) && minute >= start) || (on(day - 1) && minute < end);
}

/* The window as system-upgrade-controller wants it in a Plan, so the
 * controller also starts no upgrade Job outside it. */
export function plan_window (window) {
    if (!window) return undefined;
    return {
        days:       window.days,
        startTime:  window.start,
        endTime:    window.end,
        timeZone:   window.timezone ?? "UTC",
    };
}
