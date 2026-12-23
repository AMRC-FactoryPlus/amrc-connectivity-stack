/*
 * ACS Directory
 * Tests for asking the nodes marked offline to rebirth
 * Copyright 2026 University of Sheffield
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import MQTTCli from "../lib/mqttcli.js";

const row = name => {
    const [group_id, node_id] = name.split("/");
    return { group_id, node_id };
};

/* `offline` gives the nodes the database lists at each check. */
function mk_cli (offline, over = {}) {
    const asked = [];
    let check = 0;
    const cli = new MQTTCli({
        fplus: {
            debug:  { log: () => {} },
            CmdEsc: { rebirth: async a => { asked.push(a.toString()); } },
        },
        model: { offline_nodes: async () => (offline[check++] ?? []).map(row) },
        /* Each check is far enough after the last to ask again. */
        sleep: async () => { cli.rebirths.nodes = {}; },
        ...over,
    });
    return { cli, asked };
}

test("a node which sends no data is asked to rebirth", async () => {
    const { cli, asked } = mk_cli([["Group/Monitor"]]);
    await cli.rebirth_offline();
    assert.deepEqual(asked, ["Group/Monitor"]);
});

test("a node which has been born is not asked", async () => {
    const { cli, asked } = mk_cli([["Group/Agent", "Group/Monitor"]]);
    cli.online.add("Group/Agent");
    await cli.rebirth_offline();
    assert.deepEqual(asked, ["Group/Monitor"]);
});

test("a node which stays offline is asked three times", async () => {
    const dead = ["Group/Dead"];
    const { cli, asked } = mk_cli([dead, dead, dead, dead]);
    await cli.rebirth_offline();
    assert.deepEqual(asked, ["Group/Dead", "Group/Dead", "Group/Dead"]);
});

test("a failed request does not stop the others, and is tried again",
async () => {
    const { cli, asked } = mk_cli([["Group/One", "Group/Two"], ["Group/One"]]);
    const send = cli.fplus.CmdEsc.rebirth;
    let fail = true;
    cli.fplus.CmdEsc.rebirth = async a => {
        if (fail) { fail = false; throw new Error("503"); }
        return send(a);
    };
    await cli.rebirth_offline();
    assert.deepEqual(asked, ["Group/Two", "Group/One"]);
});

test("a new connection to the broker replaces the checks in progress",
async () => {
    const waiting = [];
    const all = ["Group/Monitor"];
    const { cli, asked } = mk_cli([all, all, all, all], {
        sleep: () => new Promise(r => waiting.push(r)),
    });
    const first = cli.rebirth_offline();
    cli.rebirth_offline();
    waiting[0]();
    await first;
    assert.deepEqual(asked, []);
});

test("in monitor-only mode nothing is asked", async () => {
    const { cli, asked } = mk_cli([["Group/Monitor"]], { silent: true });
    await cli.rebirth_offline();
    assert.deepEqual(asked, []);
});
