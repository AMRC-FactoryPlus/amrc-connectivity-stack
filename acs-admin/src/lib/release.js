/*
 * ACS Admin
 * The ACS release this console runs in
 * Copyright 2026 University of Sheffield
 */

import { ref } from "vue";
import { ACS_VERSION } from "./version.js";

/* The console's image has a content tag, so an upgrade that doesn't
 * change it keeps the pod from an earlier release, and the version
 * built into it says that release. The chart mounts the installed
 * release at /release/version.json instead. Kubernetes updates a
 * mounted ConfigMap without restarting the pod, so this follows
 * upgrades. The built-in version stands until the file loads, and
 * when there is none, as in `npm run dev`. */
export const RELEASE_URL = "/release/version.json";

export const acs_version = ref(ACS_VERSION);

export async function load_release (fetcher = globalThis.fetch) {
    try {
        const res = await fetcher(RELEASE_URL, { cache: "no-cache" });
        if (!res.ok) return;
        const body = await res.json();
        if (typeof body?.version == "string" && body.version != "")
            acs_version.value = body.version;
    }
    catch {
        /* No file, or not JSON: keep the built-in version. */
    }
}
