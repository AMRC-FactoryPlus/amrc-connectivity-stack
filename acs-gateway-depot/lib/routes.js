/*
 * ACS Gateway Depot
 * Route setup.
 * Copyright 2026 University of Sheffield AMRC
 */

import { APIv1 } from "./api-v1.js";

/* Requests from gateways carry no Factory+ credentials. */
/* Gateways call these with no Factory+ credentials: the scout and the
 * installer (box), the files they install (payload) and the files that
 * start the depot stick over the network (boot). */
export const PUBLIC = "/v1/(box|payload|boot)/(.*)";

export function routes (opts) {
    const api_v1 = new APIv1(opts);

    return app => {
        /* The Admin UI polls this API to show gateways as they arrive,
         * so a browser must never answer from its cache. This replaces
         * the cluster-wide CACHE_MAX_AGE. */
        app.use((req, res, next) => {
            res.set("Cache-Control", "no-store");
            next();
        });
        app.use("/v1", api_v1.routes);
    };
}
