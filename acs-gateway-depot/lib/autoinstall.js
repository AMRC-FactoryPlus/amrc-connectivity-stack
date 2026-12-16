/*
 * ACS Gateway Depot
 * Builds the Ubuntu installer settings for one gateway.
 * Copyright 2026 University of Sheffield AMRC
 */

import crypto               from "node:crypto";
import { execFileSync }     from "node:child_process";

/* A password that is easy to read aloud and type: no 0/O or 1/l/I. */
export function random_password (length = 16) {
    const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    return Array.from(crypto.randomBytes(length), b => alphabet[b % alphabet.length]).join("");
}

/* The installer wants a SHA-512 crypt hash, which Node cannot make. */
export function hash_password (password) {
    return execFileSync("openssl", ["passwd", "-6", "-stdin"], { input: password })
        .toString().trim();
}

function shell_quote (value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/* The gateway.conf for this gateway. K3S_DEFER makes the first boot stop
 * before K3s, because the cluster must be created on the gateway's final
 * network and not on the bench. */
export function gateway_conf (settings) {
    const lines = {
        ROLE:           "gateway",
        K3S_DEFER:      "yes",
        NORTH_IF:       settings.north_mac,
        SOUTH_IF:       settings.south_mac || "none",
        SOUTH_ADDR:     settings.south_addr || "",
        SOUTH_DNS:      settings.south_dns ? "yes" : "no",
        NTP_SERVERS:    (settings.ntp_servers ?? []).join(" "),
        NODE_IP_PORT:   settings.node_ip_port == "south" ? "south" : "north",
        FIREWALL_RULES: (settings.firewall_rules ?? [])
            .map(r => [r.proto, r.port, r.source].filter(Boolean).join(":")).join(" "),
        /* Set when this gateway replaces another and keeps its name. */
        GW_HOSTNAME:    settings.hostname ?? "",
        REGISTRY_MIRROR: settings.registry_mirror ?? "",
        APT_MIRROR:     settings.apt_mirror ?? "",
        /* gateway.conf is line-based, so the key goes in as one line of
         * base64. */
        APT_MIRROR_KEY: settings.apt_mirror_key
            ? Buffer.from(settings.apt_mirror_key).toString("base64") : "",
        APT_MIRROR_KEY_SHA256: settings.apt_mirror_key_sha256 ?? "",
        APT_MIRROR_ORIGIN: settings.apt_mirror_origin ?? "",
        /* Empty keeps 04:00. A replacement takes the old gateway's. */
        UPDATE_TIME:    settings.update_time ?? "",
    };
    return "# Written by the Gateway Depot.\n"
        + Object.entries(lines).map(([k, v]) => `${k}=${shell_quote(v)}`).join("\n") + "\n";
}

/* Write a file inside the installed system from a late-command. Base64
 * keeps quoting out of it. */
function write_file (target, content, mode) {
    const b64 = Buffer.from(content).toString("base64");
    return `echo ${b64} | base64 -d > /target${target} && chmod ${mode} /target${target}`;
}

/* The package sources a stock Ubuntu install leaves. The gateway keeps
 * them unless its site has an apt mirror (gateway/sh/apt.sh). */
export function stock_sources (arch, codename) {
    const [archive, security] = arch == "amd64"
        ? ["http://archive.ubuntu.com/ubuntu/", "http://security.ubuntu.com/ubuntu/"]
        : ["http://ports.ubuntu.com/ubuntu-ports/", "http://ports.ubuntu.com/ubuntu-ports/"];
    const entry = (uri, suites) => [
        "Types: deb",
        `URIs: ${uri}`,
        `Suites: ${suites}`,
        "Components: main restricted universe multiverse",
        "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg",
    ].join("\n") + "\n";
    return entry(archive, `${codename} ${codename}-updates ${codename}-backports`)
        + "\n" + entry(security, `${codename}-security`);
}

/* With a mirror, the installer takes its packages from us: the depot
 * stick has no package pool of its own (see lib/mirror.js). We serve
 * only the image's release, main and restricted, so the other suites
 * and components are turned off. Without one, which is how a stick
 * built by hand with its pool works, it installs from the stick. */
function apt_config (mirror, arch, url, has_ca) {
    if (!mirror) return { fallback: "offline-install" };
    /* apt in the installer does not trust a private CA. It checks every
     * file it fetches against the image's package lists, which Ubuntu
     * signs, so it can skip the certificate check for us alone. The
     * setting is removed from the gateway after the install. */
    const host = new URL(url).host;
    const conf = has_ca && url.startsWith("https:")
        ? { conf: `Acquire::https::${host}::Verify-Peer "false";\n` } : {};
    return {
        "mirror-selection":     { primary: [{ uri: url, arches: [arch] }] },
        "disable_suites":       ["updates", "backports", "security"],
        "disable_components":   ["universe", "multiverse"],
        geoip:                  false,
        /* The stick cannot install without us, so say so at once. */
        fallback:               "abort",
        ...conf,
    };
}

/* The installer's own network: DHCP on the northbound port only. Ubuntu's
 * installer otherwise takes DHCP on every port, and a machine network's
 * DHCP server can hand out a second default route, so half the
 * installer's connections to the depot leave by the wrong port and time
 * out. The installer applies this to itself before it installs. The
 * gateway's first boot replaces it with the full configuration. */
export function installer_network (box, settings) {
    const north = settings.north_mac?.toLowerCase();
    if (!north) return undefined;
    const ethernets = {
        north: { match: { macaddress: north }, dhcp4: true, dhcp6: false },
    };
    const others = (box.inventory.nics ?? [])
        .map(n => n.mac?.toLowerCase())
        .filter(mac => mac && mac != north);
    others.forEach((mac, i) => {
        ethernets[`other${i}`] = {
            match:          { macaddress: mac },
            optional:       true,
            dhcp4:          false,
            dhcp6:          false,
            "accept-ra":    false,
            "link-local":   [],
        };
    });
    return { version: 2, ethernets };
}

export function build_autoinstall (opts) {
    const { box, settings, payload, public_url, progress_token, mirror } = opts;
    const arch = box.inventory.arch;
    const k3s = payload.k3s_for(arch);
    const curl = "curl -fsS --retry 5 --retry-delay 3 --connect-timeout 10"
        + (settings.has_ca ? " --cacert /cdrom/fplus-gw/ca.pem" : "");

    return {
        autoinstall: {
            version:    1,
            locale:     settings.locale,
            keyboard:   { layout: settings.keyboard },
            timezone:   settings.timezone,
            identity:   {
                hostname:   "fpcgw-new",
                username:   settings.admin_user,
                password:   box.password_hash,
            },
            ssh: {
                "install-server":   true,
                "allow-pw":         true,
                "authorized-keys":  settings.ssh_keys ?? [],
            },
            ...(settings.north_mac ? { network: installer_network(box, settings) } : {}),
            storage:    { layout: { name: "direct", match: { path: settings.disk } } },
            apt:        apt_config(mirror, arch, `${public_url}/v1/payload/ubuntu/${arch}`,
                settings.has_ca),
            /* The depot stick carries only this kernel's installer (see
             * stick/build-stick.sh), so the installer must not pick the
             * HWE kernel. Gateways need no graphics drivers. */
            kernel:     { package: "linux-generic" },
            drivers:    { install: false },
            updates:    "security",
            /* A gateway from a USB stick powers off, so someone can take
             * the stick out and carry it to the edge. One started with
             * stick/boot-from-disk.sh is already in place, with nobody
             * there to power it on. */
            shutdown:   box.inventory.boot_from_disk ? "reboot" : "poweroff",
            /* Keep the installer's own screen output, and also post each
             * event to the depot so the Admin UI can show progress. A
             * failed post is logged by the installer and ignored. */
            ...(progress_token ? { reporting: {
                builtin:    { type: "print" },
                depot:      {
                    type:       "webhook",
                    endpoint:   `${public_url}/v1/box/${box.id}/progress/${progress_token}`,
                    level:      "INFO",
                },
            } } : {}),
            "late-commands": [
                "mkdir -p /target/opt/fplus-gw/payload /target/etc/fplus-gw",
                "chmod 700 /target/etc/fplus-gw",
                `${curl} -o /tmp/gateway.tar.gz ${public_url}/v1/payload/gateway-${payload.archive_sha}.tar.gz`,
                `echo "${payload.archive_sha}  /tmp/gateway.tar.gz" | sha256sum -c`,
                "tar -xzf /tmp/gateway.tar.gz -C /target/opt/fplus-gw",
                `${curl} -o /target/opt/fplus-gw/payload/k3s-${arch} ${public_url}/v1/payload/k3s-${arch}`,
                `echo "${k3s.sha}  /target/opt/fplus-gw/payload/k3s-${arch}" | sha256sum -c`,
                write_file("/etc/fplus-gw/gateway.conf", gateway_conf(settings), 600),
                "install -m 600 /run/fplus-gw/depot.json /target/etc/fplus-gw/depot.json",
                "if [ -f /cdrom/fplus-gw/ca.pem ]; then install -m 644 /cdrom/fplus-gw/ca.pem /target/etc/fplus-gw/ca.pem; fi",
                /* The installer leaves us as the gateway's package
                 * source. Put Ubuntu's own back. */
                ...(mirror ? [
                    write_file("/etc/apt/sources.list.d/ubuntu.sources",
                        stock_sources(arch, mirror.codename), 644),
                    "rm -f /target/etc/apt/apt.conf.d/94curtin-config",
                ] : []),
                "cp /target/opt/fplus-gw/units/*.service /target/etc/systemd/system/",
                "curtin in-target -- systemctl enable fplus-gw-firstboot.service fplus-gw-agent.service",
                "python3 /cdrom/fplus-gw/agent.py report installed || true",
            ],
            /* If anything above fails, say so, so the page does not show
             * "installing" for ever. */
            "error-commands": [
                /* First send the end of the journal, which holds the
                 * output of the command that failed, while the depot
                 * still takes it. */
                ...(progress_token ? [
                    "journalctl -b --no-pager -o short-monotonic -n 400"
                    + ` | ${curl} -m 30 -H 'Content-Type: text/plain' --data-binary @-`
                    + ` ${public_url}/v1/box/${box.id}/install-journal/${progress_token}`
                    + " || true",
                ] : []),
                "python3 /cdrom/fplus-gw/agent.py report install-failed || true",
            ],
        },
    };
}
