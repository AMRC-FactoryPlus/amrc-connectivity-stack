/*
 * ACS Edge Agent
 * Test fixture: how the Edge Agent of the release before form 2 read
 * its config, copied from that release and not to be changed
 * Copyright 2026 University of Sheffield
 *
 * Copied from acs-edge/utils/FormatConfig.ts (reHashConf) and
 * acs-edge/lib/translator.ts (fetchConfig and start) of the release
 * before the Edge Agent read config form 2. Only the lines that decide
 * which connections and devices run are kept, each as it was, except
 * that chooseDeviceInfo is replaced by its answer at that release: only
 * a "Driver" connection runs. The earlier-release test gives this a
 * form 2 config.
 */

/* reHashConf, as it was, without the metric building, which a config
 * with no deviceConnections never reaches. */
export function earlier_rehash (conf: any) {
    conf.deviceConnections?.forEach((devConn: any, i: number) => {
        devConn.devices?.forEach((dev: any, j: number) => {
            dev.pollInt = devConn.pollInt;
            dev.payloadFormat = devConn.payloadFormat;
            dev.delimiter = devConn.delimiter;
            conf.deviceConnections[i].devices[j].metrics = [];
            delete conf.deviceConnections[i].devices[j].tags;
        });
    });
    return conf;
}

/* What the earlier agent ran from a config: the connections it
 * started, the devices it made, and the connections it raised a "not
 * started" alert for. */
export function earlier_run (config: any) {
    const valid = true;
    /* fetchConfig */
    const conns = config && valid ? earlier_rehash(config).deviceConnections : [];
    const conf = { deviceConnections: conns as any[] | undefined };

    /* start: the alert list, then setupConnection for each entry,
     * which runs the devices nested in it. */
    const notStarted = (conf.deviceConnections ?? [])
        .filter(c => c?.connType != "Driver")
        .map(c => c?.name);
    const connections: string[] = [];
    const devices: string[] = [];
    conf?.deviceConnections?.forEach(c => {
        if (c?.connType != "Driver") return;
        connections.push(c.name);
        c.devices?.forEach((d: any) => devices.push(d.deviceId));
    });
    return { connections, devices, notStarted };
}
