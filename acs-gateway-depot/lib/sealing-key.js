/*
 * ACS Gateway Depot
 * An edge cluster's sealing keys: checking what a person uploads.
 * Copyright 2026 University of Sheffield AMRC
 */

import { DepotError }   from "./errors.js";

/* An edge cluster's Sealed Secrets controller decrypts the secrets in
 * the cluster's Git repo with its own private keys, which live only in
 * the cluster. A gateway that takes over a cluster's control plane
 * starts a new cluster, so it needs those keys or the secrets stay
 * sealed. A person carries them across as the JSON that this prints on
 * the old cluster:
 *
 *   kubectl -n sealed-secrets get secret \
 *       -l sealedsecrets.bitnami.com/sealed-secrets-key -o json
 *
 * The Gateway Depot's own "Download sealing key" gives the same JSON.
 * The depot never stores the keys: it checks them, holds them in
 * memory with the onboarding job and hands them to the gateway once. */

export const KEY_LABEL = "sealedsecrets.bitnami.com/sealed-secrets-key";

/* Sealed Secrets adds a key every 30 days and keeps the old ones. */
const MAX_KEYS = 200;
const NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

function b64_text (value) {
    if (typeof value != "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
        return null;
    return Buffer.from(value, "base64").toString("latin1");
}

/* Turn what a person uploaded into a list of { name, crt, key }, with
 * crt and key still base64 as Kubernetes keeps them. Throws a
 * DepotError a person can act on if the text is not a set of sealing
 * keys. An empty upload means no keys. */
export function parse_sealing_keys (text) {
    if (text == null || String(text).trim() == "") return [];

    let doc;
    try { doc = JSON.parse(String(text)); }
    catch {
        throw new DepotError(400,
            "The sealing key file is not JSON. Make it with kubectl's -o json.");
    }

    const items = doc?.kind == "List" || Array.isArray(doc?.items)
        ? doc.items : [doc];
    if (!Array.isArray(items) || !items.length)
        throw new DepotError(400, "The sealing key file holds no keys.");
    if (items.length > MAX_KEYS)
        throw new DepotError(400, "The sealing key file holds too many keys.");

    return items.map(s => {
        const name = s?.metadata?.name;
        const crt = s?.data?.["tls.crt"], key = s?.data?.["tls.key"];
        if (s?.kind != "Secret" || !NAME.test(name ?? "")
            || !b64_text(crt)?.includes("BEGIN CERTIFICATE")
            || !b64_text(key)?.includes("PRIVATE KEY"))
            throw new DepotError(400,
                "The sealing key file must hold Sealed Secrets keys: Secrets with a certificate and a private key.");
        return { name, crt, key };
    });
}

/* The same keys as a kubectl List, which is what a person downloads
 * and uploads again. */
export function sealing_key_list (keys) {
    return {
        apiVersion: "v1",
        kind:       "List",
        items:      keys.map(k => ({
            apiVersion: "v1",
            kind:       "Secret",
            type:       "kubernetes.io/tls",
            metadata:   { name: k.name, labels: { [KEY_LABEL]: "active" } },
            data:       { "tls.crt": k.crt, "tls.key": k.key },
        })),
    };
}
