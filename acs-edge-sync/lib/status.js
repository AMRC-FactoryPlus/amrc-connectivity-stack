/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Sync Op
 * Send this cluster's status to the Cluster Manager
 * Copyright 2026 University of Sheffield AMRC
 */

import { Edge } from "./uuids.js";

/* ConfigDB can only grant writes per app, so a direct write would let
 * any cluster change every cluster's status. The Cluster Manager
 * checks the status comes from this cluster's own sync account and
 * writes it for us. */
export class ClusterStatus {
    constructor (opts) {
        this.fplus = opts.fplus;
        this.cluster = opts.cluster;
    }

    /* Merge `data` into this cluster's status. */
    async patch (data) {
        const res = await this.fplus.Fetch.fetch({
            service:    Edge.Service.EdgeDeployment,
            url:        `v1/cluster/${this.cluster}/edge-status`,
            method:     "PATCH",
            headers:    { "Content-Type": "application/merge-patch+json" },
            body:       JSON.stringify(data),
        });
        if (res.status != 204)
            throw new Error(`Cluster Manager refused our status: ${res.status}`);
    }
}
