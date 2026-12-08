/*
 * ACS service setup
 * Fingerprint the MQTT broker's permissions
 * Copyright 2026 University of Sheffield AMRC
 *
 * The broker works out a client's topic permissions once, when the
 * client connects: it reads the client's ACL from Auth and expands each
 * entry whose permission has an MQTT permission template in ConfigDB. A
 * client that is already connected keeps the permissions it connected
 * with. So when service setup changes those templates or anyone's ACL,
 * the broker has to be restarted to make every client connect again.
 *
 * Restarting it on every upgrade costs each client a minute or more of
 * data, because they all reconnect and authenticate at once. This step
 * hashes everything the broker reads into one fingerprint. The Job's
 * last container compares it with the one stored on the broker's
 * Deployment, and restarts the broker only when they differ.
 *
 * Sparkplug addresses are left out. The broker reads them too, but
 * service setup never changes the address of an existing node.
 */

import crypto           from "crypto";
import fs               from "fs/promises";

import { MQTT }         from "./uuids.js";

/* How many ACLs to fetch from Auth at once. */
const ACL_BATCH = 8;

/* JSON with object keys sorted, so equal values always hash the same. */
function canonical (value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value == "object")
        return `{${Object.keys(value).sort()
            .map(k => `${JSON.stringify(k)}:${canonical(value[k])}`)
            .join(",")}}`;
    return JSON.stringify(value) ?? "null";
}

/** Hash the broker's view of the permissions.
 *
 * @param templates A Map from permission UUID to its MQTT template.
 * @param acls A Map from principal UUID to its ACL from Auth, a list
 * of `{ permission, target }` entries.
 * @returns A hex SHA-256 fingerprint.
 */
export function acl_fingerprint (templates, acls) {
    const perms = [...templates.keys()].sort();
    const entries = [...acls]
        .flatMap(([principal, acl]) => acl
            .filter(e => templates.has(e.permission))
            .map(e => `${principal} ${e.permission} ${e.target}`))
        .sort();
    /* In case Auth returns an entry twice. */
    const unique = [...new Set(entries)];

    return crypto.createHash("sha256")
        .update(canonical({
            templates:  perms.map(p => [p, templates.get(p)]),
            acl:        unique,
        }))
        .digest("hex");
}

/* A principal's ACL from Auth. Auth answers 404 for a principal it
 * lists but holds no ACL for. The broker can give such a principal no
 * topics, so that is an empty ACL, not a reason to give up on the
 * fingerprint and restart the broker. */
async function fetch_acl (fplus, principal) {
    try {
        return await fplus.Auth.fetch_auth_acl("uuid", principal);
    }
    catch (e) {
        if (e?.status == 404) return [];
        throw e;
    }
}

/** Read what the broker reads and fingerprint it.
 * @returns A hex SHA-256 fingerprint.
 */
export async function mqtt_acl_fingerprint (ss) {
    const { fplus, log } = ss;

    const templates = await fplus.ConfigDB
        .get_all_configs(MQTT.App.PermTemplate);
    if (!templates)
        throw new Error("Can't list the MQTT permission templates");

    const principals = await fplus.Auth.list_principals();
    const acls = new Map();
    for (let i = 0; i < principals.length; i += ACL_BATCH) {
        const batch = principals.slice(i, i + ACL_BATCH);
        const got = await Promise.all(batch.map(p =>
            fetch_acl(fplus, p)));
        batch.forEach((p, j) => acls.set(p, got[j]));
    }
    log("Fingerprinting %d MQTT templates and %d principals' ACLs",
        templates.size, acls.size);

    return acl_fingerprint(templates, acls);
}

/** Write the fingerprint for the broker restart container to read.
 * A failure writes nothing, which makes that container restart the
 * broker, as it did before this step existed.
 */
export async function write_mqtt_acl_fingerprint (ss, file) {
    try {
        const fp = await mqtt_acl_fingerprint(ss);
        await fs.writeFile(file, fp + "\n");
        ss.log("MQTT permission fingerprint %s", fp);
    }
    catch (e) {
        ss.log("Can't fingerprint the MQTT permissions, the broker will be restarted: %s", e);
    }
}
