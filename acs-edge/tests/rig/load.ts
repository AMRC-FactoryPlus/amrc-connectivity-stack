/*
 * ACS Edge Agent
 * Split-driver cluster rig: create the rig's Edge Agents, connections
 * and devices on an ACS installation
 * Copyright 2026 University of Sheffield
 *
 *   load --rig <rig.json> [--cluster <uuid>] [--hostname <host>]
 *       [--derived] [--yes]
 *
 * --derived gives two rig devices derived metrics, for the
 * `derived-metrics` scenario: the device on a pushed connection and
 * the device on a polled connection with the most numeric metrics.
 * Each gets a `Derived` rule on new metrics in its origin map, and the
 * same rules on its tags in its Edge Agent's config (derived.ts says
 * which rules). It can be run again on a loaded rig, before or after
 * the upgrade, and replaces the rules it added before.
 *
 * Without --yes it prints every write and makes none. Credentials come
 * from the environment as for any service client: DIRECTORY_URL,
 * SERVICE_USERNAME and SERVICE_PASSWORD.
 *
 * Every connection is created in its built-in form, which is the
 * state a site is in before version 7: the built-in DriverDef, and an
 * Edge Agent config entry of `connType` OPC UA, MQTT, REST or UDP. The
 * writes are the ones the Manager makes:
 *
 *  - Edge Agent: an EdgeAgent object, its Info name, and last of all
 *    its EdgeAgentDeployment (NewEdgeDeploymentDialog.vue), which
 *    makes the edge cluster deploy it.
 *  - Connection: an EdgeAgentConnection object, Info, and its
 *    ConnectionConfiguration (NewConnectionDialog.vue). Its password
 *    is sealed into the node's Secret through the Manager's own
 *    endpoint, and the config holds the `__FPSI__` placeholder.
 *  - Device: a Device object, Info, and DeviceInformation
 *    (NewDeviceDialog.vue), with the origin map and schema the
 *    Manager's origin map editor saves, rebuilt from the device's
 *    tags. The ISA-95 placement step at the upgrade places each device
 *    from the hierarchy in it, so its hierarchy metrics stay the same.
 *  - The Edge Agent config: written whole from the source entries,
 *    pointed at the mocks, as the source site has it today. The
 *    Manager would build the same tags from the origin maps.
 *
 * UUIDs are made from the rig's prefix and each object's place in the
 * rig, so running it again finds the same objects. A second run
 * rewrites nothing that has moved: a connection whose driver is no
 * longer the built-in one, or an agent whose config has a split
 * driver entry, is left alone, so running it after the upgrade can't
 * undo the upgrade. An existing EdgeAgentDeployment is never
 * rewritten, because the upgrade adds the sidecars to it.
 */

import { load } from "./objects.js";
import { read_rig } from "./rig.js";

function parse_args (argv: string[]) {
    const opts: { [k: string]: string | boolean } = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a == "--yes") opts.yes = true;
        else if (a == "--derived") opts.derived = true;
        else if (a.startsWith("--")) opts[a.slice(2)] = argv[++i];
        else throw new Error(`Unexpected argument ${a}`);
    }
    return opts;
}

async function main () {
    const args = parse_args(process.argv.slice(2));
    if (typeof args.rig != "string") {
        console.error("Usage: load --rig <rig.json> [--cluster uuid] [--hostname host] [--derived] [--yes]");
        process.exit(2);
    }
    await load(read_rig(args.rig), {
        cluster:    args.cluster as string | undefined,
        hostname:   args.hostname as string | undefined,
        dry:        !args.yes,
        derived:    !!args.derived,
    });
    process.exit(0);
}

if (process.argv[1]?.match(/load\.[jt]s$/))
    await main();
