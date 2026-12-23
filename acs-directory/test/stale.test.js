/*
 * ACS Directory
 * Tests for alerts and links a device stops and starts publishing, and
 * for finding the nodes which are offline
 * Copyright 2026 University of Sheffield
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { after, before, test } from "node:test";

import { Pg } from "@amrc-factoryplus/pg-client";

import Queries from "../lib/queries.js";

/* These run the real SQL, so they need an empty database to migrate.
 * The usual PG* variables say which one. To run them locally:
 *
 *     docker run --rm -d -p 5432:5432 -e POSTGRES_PASSWORD=test postgres:16
 *     PGHOST=localhost PGUSER=postgres PGPASSWORD=test npm test
 */
const skip = process.env.PGHOST ? false : "PGHOST is not set";

const SQL = new URL("../sql/", import.meta.url);

let cli, q;

before(async () => {
    if (skip) return;
    cli = new Pg.Client();
    await cli.connect();
    const files = ["migration.sql"];
    for (let v = 5; v <= Queries.DBVersion; v++)
        files.push(`v${v}.sql`);
    for (const f of files)
        await cli.query(await fs.readFile(new URL(f, SQL), "utf8"));
    q = new Queries(cli.query.bind(cli));
});

after(() => cli?.end());

function mk_alert (active) {
    return {
        uuid:   randomUUID(),
        type:   randomUUID(),
        metric: "Alerts/Connection/PLC/Active",
        stamp:  new Date("2026-01-01T00:00:00Z"),
        active,
    };
}

/* What a birth does with the alerts it carries. */
async function birth (dev, alerts) {
    for (const a of alerts)
        await q.record_alert(dev, a);
    await q.record_stale_alerts(dev, alerts.map(a => a.uuid));
}

const listed = async alert =>
    (await q.alert_list({ type: alert.type, active_only: false }))
        .map(a => a.uuid);

test("an alert a device publishes again is listed again", { skip }, async () => {
    const dev = await q.find_or_create("device", randomUUID());
    const alert = mk_alert(false);

    await birth(dev, [alert]);
    assert.deepEqual(await listed(alert), [alert.uuid]);

    await birth(dev, []);
    assert.deepEqual(await listed(alert), []);

    /* Nothing about the alert has changed since it was last seen. */
    await birth(dev, [alert]);
    assert.deepEqual(await listed(alert), [alert.uuid]);
    assert.equal((await q.alert_by_uuid(alert.uuid)).uuid, alert.uuid);

    await q.update_alert_active(alert.uuid, true, new Date());
    const active = await q.alert_list({ type: alert.type, active_only: true });
    assert.deepEqual(active.map(a => a.uuid), [alert.uuid]);
});

test("an alert which returns unchanged keeps its last change", { skip }, async () => {
    const dev = await q.find_or_create("device", randomUUID());
    const alert = mk_alert(false);

    await birth(dev, [alert]);
    const first = await q.alert_by_uuid(alert.uuid);
    await birth(dev, []);
    await birth(dev, [{ ...alert, stamp: new Date("2026-02-01T00:00:00Z") }]);

    const again = await q.alert_by_uuid(alert.uuid);
    assert.deepEqual(again.last_change, first.last_change);
});

test("a link a device publishes again is listed again", { skip }, async () => {
    const uuid = randomUUID();
    const dev = await q.find_or_create("device", uuid);
    const link = {
        uuid:       randomUUID(),
        source:     uuid,
        relation:   randomUUID(),
        target:     randomUUID(),
    };

    await q.record_link(dev, link);
    await q.record_stale_links(dev, [link.uuid]);
    assert.deepEqual(await q.link_list_by_device(uuid), [link.uuid]);

    await q.record_stale_links(dev, []);
    assert.deepEqual(await q.link_list_by_device(uuid), []);

    await q.record_link(dev, link);
    await q.record_stale_links(dev, [link.uuid]);
    assert.deepEqual(await q.link_list_by_device(uuid), [link.uuid]);
});

test("only nodes whose last session has closed are offline", { skip }, async () => {
    const group = randomUUID();
    const born = async (name, uuid = randomUUID()) => {
        const [node, device] = name.split("/");
        await q.record_birth({
            devid:      await q.find_or_create("device", uuid),
            addrid:     await q.find_or_create_address({ group, node, device }),
            time:       new Date(),
            top_schema: randomUUID(),
        });
        return uuid;
    };
    const offline = async () => (await q.offline_nodes())
        .filter(n => n.group_id == group)
        .map(n => n.node_id);

    await born("Agent");
    await born("Agent/Device");
    await born("Monitor");
    const moved = await born("Old");
    assert.deepEqual(await offline(), []);

    /* As when the Directory starts */
    await q.close_all_sessions(new Date());
    assert.deepEqual(await offline(), ["Agent", "Monitor", "Old"]);

    await born("Agent");
    await born("New", moved);
    assert.deepEqual(await offline(), ["Monitor"]);
});
