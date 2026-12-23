/*
 * ACS Edge Agent
 * Showcase demo: load Cell 4 onto an ACS installation, or remove it
 * Copyright 2026 University of Sheffield
 *
 *   load-demo [--cluster <uuid>] [--yes] [--reset] [--remove]
 *       [--state <file>] [--spec <cell4.json>]
 *
 * Without --yes it prints every write and makes none. Credentials come
 * from the environment as for any service client: DIRECTORY_URL, and
 * SERVICE_USERNAME and SERVICE_PASSWORD or a Kerberos ccache. The edge
 * cluster is the one named, the one the demo is already on, or the
 * only one.
 *
 * demo/cell4.json says what to make. Every object gets a v5 UUID made
 * from its name (demo/cell4.ts `demo_ids`), so a second load finds the
 * objects the first made. The writes are the Admin UI's, in this
 * order:
 *
 *  1. the ISA-95 vocabulary, each node before its parent: an object of
 *     the level's class, Info, and ISA95Vocabulary with its children;
 *  2. a local schema per device type, as the schema editor's
 *     publishNew writes it, with `$id` and `Schema_UUID` agreeing;
 *  3. the Edge Agents: an EdgeAgent object and Info;
 *  4. the connections: an EdgeAgentConnection object, Info with its
 *     `k8s_name`, and ConnectionConfiguration;
 *  5. the devices: a Device object, Info, ISA95Placement and Device
 *     Information, each checked first as the Admin checks a save;
 *  6. each node's Edge Agent config, in form 2, built with the shared
 *     `apply_device`, `apply_connection` and `prune_connections`;
 *  7. each node's EdgeAgentDeployment, with the driver values of its
 *     connections and the agent's CPU and memory limits, which makes
 *     the edge cluster deploy it.
 *
 * An object that is already there and differs from the demo, such as
 * a device the presenter has changed, is left as it is and reported.
 * --reset writes every object as the demo has it and builds each
 * Edge Agent config from empty, which undoes the walkthrough's saves.
 *
 * --remove deletes what a load made, in the order that ConfigDB
 * accepts: the deployments first, so the agents stop, then the
 * objects each agent owns (such as Edge Scout results, which ConfigDB
 * will not let outlive their owner), the Edge Agent configs, the
 * devices, the connections, the agents, the schemas and the
 * vocabulary. It finds the agents by their UUIDs and by any deployment
 * whose name starts with `Demo_`, and every device and connection on
 * them.
 *
 * --state writes the UUIDs of everything the demo has to a file, for
 * the demo's checks.
 */

import { read_cell4 } from "./demo/cell4.js";
import { load_demo, remove_demo } from "./demo/loader-objects.js";

function parse_args (argv: string[]) {
    const opts: { [k: string]: string | boolean } = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a == "--yes" || a == "--reset" || a == "--remove") opts[a.slice(2)] = true;
        else if (a == "--cluster" || a == "--state" || a == "--spec") {
            if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
            opts[a.slice(2)] = argv[++i];
        }
        else throw new Error(`Unexpected argument ${a}`);
    }
    return opts;
}

async function main () {
    let args;
    try { args = parse_args(process.argv.slice(2)); }
    catch (e: any) {
        console.error("%s\nUsage: load-demo [--cluster uuid] [--yes] [--reset] [--remove] [--state file] [--spec cell4.json]",
            e.message);
        process.exit(2);
    }
    const spec = read_cell4(args.spec as string | undefined);
    if (args.remove)
        await remove_demo(spec, { dry: !args.yes });
    else
        await load_demo(spec, {
            cluster:    args.cluster as string | undefined,
            dry:        !args.yes,
            reset:      !!args.reset,
            state:      args.state as string | undefined,
        });
    process.exit(0);
}

if (process.argv[1]?.match(/load-demo\.[jt]s$/))
    await main();
