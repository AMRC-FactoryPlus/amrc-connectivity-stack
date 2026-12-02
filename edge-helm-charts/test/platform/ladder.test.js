/*
 * ACS edge charts
 * Checks on the k3s and Flux ladder edge clusters are moved along
 * Copyright 2026 University of Sheffield
 */

import assert           from "node:assert/strict";
import crypto           from "node:crypto";
import fs               from "node:fs";
import path             from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import YAML             from "yaml";

const here = path.dirname(fileURLToPath(import.meta.url));
const charts = path.join(here, "../../charts");
const depot_env = path.join(here, "../../../acs-gateway-depot/gateway/versions.env");
const acs_chart = path.join(here, "../../../deploy/Chart.yaml");

const ladder = YAML.parse(
    fs.readFileSync(path.join(charts, "platform/ladder.yaml"), "utf8"));

/* The shared folder edge clusters used before Flux had a folder per
 * version. Clusters not yet moved still apply it, so it must not
 * change: a newer Flux there would skip the migrate step. */
const FROZEN_FLUX_SYSTEM =
    "d201047f65ffae3cb301d6f6edf6c1c72493c4467a6a822ac2f2b3724e3908c5";

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const K3S = /^v1\.(\d+)\.\d+\+k3s\d+$/;
const FLUX = /^2\.(\d+)\.\d+$/;
const MONTH = /^\d{4}-\d{2}$/;

const minor = (re, v) => Number(re.exec(v)?.[1]);
const kminor = v => Number(v.split(".")[1]);

function env_file (file) {
    const vars = {};
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const m = /^([A-Z0-9_]+)="?([^"]*)"?$/.exec(line.trim());
        if (m) vars[m[1]] = m[2];
    }
    return vars;
}

describe("the pin", () => {
    test("is the last entry of each list", () => {
        assert.equal(ladder.pin.k3s, ladder.k3s.at(-1).version);
        assert.equal(ladder.pin.flux, ladder.flux.at(-1).version);
    });

    test("is a pair the pinned Flux supports", () => {
        const [lo, hi] = ladder.flux.at(-1).kubernetes.map(kminor);
        const k = minor(K3S, ladder.pin.k3s);
        assert.ok(k >= lo && k <= hi,
            `k3s 1.${k} is outside Flux ${ladder.pin.flux}'s 1.${lo} to 1.${hi}`);
    });

    test("is Gateway Depot's k3s version", () => {
        const env = env_file(depot_env);
        assert.equal(env.K3S_VERSION, ladder.pin.k3s);
        assert.equal(env.K3S_PREVIOUS, ladder.k3s.at(-2).version);
    });
});

describe("the ACS chart", () => {
    test("names the pin and the central Kubernetes range", () => {
        const chart = YAML.parse(fs.readFileSync(acs_chart, "utf8"));
        const a = chart.annotations ?? {};
        assert.equal(a["factoryplus.app.amrc.co.uk/edge-pin"],
            `k3s=${ladder.pin.k3s},flux=${ladder.pin.flux}`);
        assert.equal(a["factoryplus.app.amrc.co.uk/kubernetes"],
            ladder.central.kubernetes.join("-"));
    });
});

describe("the k3s ladder", () => {
    test("has valid versions, one per minor, with none skipped", () => {
        const minors = ladder.k3s.map(e => {
            assert.match(e.version, K3S);
            return minor(K3S, e.version);
        });
        minors.slice(1).forEach((m, i) =>
            assert.equal(m, minors[i] + 1, `1.${minors[i]} is followed by 1.${m}`));
    });

    test("never goes back to an earlier build month", () => {
        ladder.k3s.forEach(e => assert.match(String(e.built), MONTH, e.version));
        ladder.k3s.slice(1).forEach((e, i) => {
            const prev = ladder.k3s[i];
            assert.ok(e.built >= prev.built,
                `${e.version} (${e.built}) is older than ${prev.version} (${prev.built})`);
        });
    });

    test("has a digest for every upgrade image", () => {
        ladder.k3s.forEach(e => assert.match(e.digest ?? "", DIGEST, e.version));
    });
});

describe("the Flux ladder", () => {
    test("has valid versions, one per minor, with none skipped", () => {
        const minors = ladder.flux.map(e => {
            assert.match(e.version, FLUX);
            return minor(FLUX, e.version);
        });
        minors.slice(1).forEach((m, i) =>
            assert.equal(m, minors[i] + 1, `2.${minors[i]} is followed by 2.${m}`));
    });

    test("can always reach the next Flux version", () => {
        ladder.flux.forEach(e => {
            const [lo, hi] = e.kubernetes.map(kminor);
            assert.ok(lo <= hi, e.version);
        });
        /* A cluster on the top Kubernetes version one Flux supports
         * must be able to take the next Flux. */
        ladder.flux.slice(1).forEach((e, i) => {
            const prev = ladder.flux[i];
            assert.ok(kminor(e.kubernetes[0]) <= kminor(prev.kubernetes[1]),
                `no Kubernetes version runs both ${prev.version} and ${e.version}`);
        });
    });

    test("names what each version removes, and has a CLI digest", () => {
        ladder.flux.forEach(e => {
            assert.ok(Array.isArray(e.removes), e.version);
            e.removes.forEach(api => assert.match(api, /^[a-z.]+\.fluxcd\.io\/v\w+$/));
            assert.match(e.cli_digest ?? "", DIGEST, e.version);
        });
    });

    test("has a folder made by that Flux version", () => {
        for (const e of ladder.flux) {
            const file = path.join(charts, `flux-system-v${e.version}`,
                "gotk-components.yaml");
            assert.ok(fs.existsSync(file), `no ${file}`);
            const head = fs.readFileSync(file, "utf8").slice(0, 200);
            assert.match(head, new RegExp(`Flux Version: v${e.version.replaceAll(".", "\\.")}\\n`));
        }
    });

    test("leaves the shared flux-system folder alone", () => {
        const dir = path.join(charts, "flux-system");
        const yamls = fs.readdirSync(dir).filter(f => f.endsWith(".yaml"));
        assert.deepEqual(yamls, ["flux-system.yaml"]);
        const sum = crypto.createHash("sha256")
            .update(fs.readFileSync(path.join(dir, "flux-system.yaml")))
            .digest("hex");
        assert.equal(sum, FROZEN_FLUX_SYSTEM);
    });
});

describe("images", () => {
    test("pin kubectl by digest", () => {
        assert.match(ladder.images.kubectl, /@sha256:[0-9a-f]{64}$/);
    });

    test("name the upgrade and CLI repositories without a tag", () => {
        assert.doesNotMatch(ladder.images.k3s_upgrade, /[:@]/);
        assert.doesNotMatch(ladder.images.flux_cli.split("/").at(-1), /[:@]/);
    });
});

describe("Kubernetes support", () => {
    test("has an end date for the central range and every pinned version", () => {
        const [lo, hi] = ladder.central.kubernetes.map(kminor);
        for (let m = lo; m <= hi; m++)
            assert.match(ladder.kubernetes[`1.${m}`] ?? "", /^\d{4}-\d{2}-\d{2}$/, `1.${m}`);
        assert.ok(ladder.kubernetes[`1.${minor(K3S, ladder.pin.k3s)}`]);
    });
});
