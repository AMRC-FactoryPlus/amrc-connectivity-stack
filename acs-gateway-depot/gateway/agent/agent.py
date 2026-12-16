#!/usr/bin/env python3
# ACS Cell Gateway depot
# The part of the Gateway Depot that runs on the gateway.
# Copyright 2026 University of Sheffield AMRC
#
# It has three jobs, chosen by the first argument:
#
#   scout   Runs inside the Ubuntu installer, before anything is written
#           to disk. Tells the Gateway Depot service what hardware this
#           machine has, then waits. When someone approves the machine on
#           the service's page, it writes the installer settings they
#           chose and exits, and the installer carries on with them.
#   report  Runs at the end of the install to say it finished.
#   agent   Runs on the installed gateway. Checks in with the service and
#           runs the jobs it hands over: onboarding, making a join token
#           so another gateway can join this one's cluster, removing a
#           dead gateway's node so its replacement can take its place,
#           and moving the time it installs updates.
#
# Standard library only, because it has to run in the installer.

import json
import os
import re
import secrets
import shlex
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

STICK_CONF = "/cdrom/fplus-gw/depot.json"
STICK_CA = "/cdrom/fplus-gw/ca.pem"
LIVE_CONF = "/run/fplus-gw/depot.json"
NORTH_MAC = "/run/fplus-north-mac"
PIN_NETPLAN = "/etc/netplan/99-fplus-north.yaml"
ETC = "/etc/fplus-gw"
STATE = "/var/lib/fplus-gw"
ROOT = "/opt/fplus-gw"
LOG = "/var/log/fplus-gw.log"


def stamp():
    """The time at the start of each gateway log line: UTC, to the
    second. The Gateway Depot and the Admin UI read it in this form."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def say(msg):
    print(f"fplus-gw: {msg}", flush=True)


def read(path, default=""):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return default


def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


class Service:
    """The Gateway Depot service, as this gateway sees it."""

    def __init__(self, conf, ca=None):
        self.url = conf["url"].rstrip("/")
        self.id = conf["id"]
        self.secret = conf["secret"]
        self.ctx = ssl.create_default_context(cafile=ca) if ca and os.path.exists(ca) else None

    def post(self, path, body, auth=False):
        # The secret goes in the body. The service's HTTP layer would
        # take an Authorization header for a Factory+ credential.
        if auth:
            body = {**body, "secret": self.secret}
        req = urllib.request.Request(
            self.url + path, data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=20, context=self.ctx) as res:
            return json.load(res)


# ---- inventory ----

def nics():
    out = []
    for name in sorted(os.listdir("/sys/class/net")):
        base = f"/sys/class/net/{name}"
        if not os.path.exists(f"{base}/device") or os.path.isdir(f"{base}/wireless"):
            continue
        if read(f"{base}/type") != "1":
            continue
        addr = run(["ip", "-o", "-4", "addr", "show", "dev", name, "scope", "global"]).split()
        out.append({
            "name": name,
            "mac": read(f"{base}/address").lower(),
            "link": read(f"{base}/carrier") == "1",
            "speed": read(f"{base}/speed"),
            "driver": os.path.basename(os.path.realpath(f"{base}/device/driver")),
            "ipv4": addr[3] if len(addr) > 3 else "",
        })
    return out


def disks():
    try:
        data = json.loads(run(["lsblk", "-J", "-d", "-b", "-o", "NAME,SIZE,MODEL,SERIAL,TYPE,TRAN,RM"]))
    except ValueError:
        return []
    out = []
    for d in data.get("blockdevices", []):
        # Not the USB stick we booted from, and not CD drives or loop devices.
        if d.get("type") != "disk" or d.get("rm") in (True, "1", 1) or d.get("tran") == "usb":
            continue
        out.append({
            "path": f"/dev/{d['name']}",
            "size": int(d.get("size") or 0),
            "model": (d.get("model") or "").strip(),
            "serial": (d.get("serial") or "").strip(),
            "transport": d.get("tran") or "",
        })
    return out


def inventory():
    dmi = "/sys/class/dmi/id"
    arch = {"x86_64": "amd64", "aarch64": "arm64"}.get(os.uname().machine, os.uname().machine)
    mem = 0
    for line in read("/proc/meminfo").splitlines():
        if line.startswith("MemTotal:"):
            mem = int(line.split()[1]) * 1024
    return {
        "serial": read(f"{dmi}/product_serial"),
        "vendor": read(f"{dmi}/sys_vendor"),
        "model": read(f"{dmi}/product_name"),
        "arch": arch,
        "memory": mem,
        "cpus": os.cpu_count(),
        "nics": nics(),
        "disks": disks(),
        # stick/boot-from-disk.sh started the stick, so nobody is at the
        # machine to power it on after the install.
        "boot_from_disk": "fplus-boot-from-disk" in read("/proc/cmdline").split(),
        # More than one means the depot is not the only way out.
        "default_routes": default_route_lines(),
    }


# ---- scout ----

def pinned_netplan(north, others):
    """The live system's netplan with DHCP on the `north` MAC only. The
    same file stick/fetch-stick.sh writes: each port is matched by its own
    address, and the live system's wildcard entries match no port."""
    lines = [
        "network:",
        "  version: 2",
        "  ethernets:",
        '    zz-all-en: {match: {name: "fplus-none-en*"}, dhcp4: false}',
        '    zz-all-eth: {match: {name: "fplus-none-eth*"}, dhcp4: false}',
        f'    fplus-north: {{match: {{macaddress: "{north}"}}, dhcp4: true, dhcp6: false}}',
    ]
    for i, mac in enumerate(m for m in others if m != north):
        lines.append(f'    fplus-off{i}: {{match: {{macaddress: "{mac}"}}, optional: true,'
                     " dhcp4: false, dhcp6: false, accept-ra: false, link-local: []}")
    return "\n".join(lines) + "\n"


def reaches(url, port):
    """Whether a connection to the service leaves by `port` and gets an
    answer."""
    parts = urllib.parse.urlsplit(url)
    target = (parts.hostname, parts.port or (443 if parts.scheme == "https" else 80))
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, port.encode())
            s.settimeout(5)
            s.connect((socket.gethostbyname(target[0]), target[1]))
        return True
    except OSError:
        return False


def pin_network(url):
    """Make sure the live system takes DHCP on the northbound port only.

    Left alone it takes DHCP on every port, and a machine network's DHCP
    server can hand out a router too. Every connection that leaves by that
    second default route hangs until the kernel gives up, and the
    installer waits for each of its progress posts, so the install
    crawls. A gateway started with stick/boot-from-disk.sh is pinned
    already, by the initramfs, to the port that downloaded the stick. One
    started from a USB stick is pinned here, to the first port that
    reaches the service. Returns whether the network is pinned, so the
    scout can try again until a port reaches the service."""
    if os.path.exists(NORTH_MAC):
        return True
    ports = nics()
    north = next((n for n in ports if n["ipv4"] and reaches(url, n["name"])), None)
    if not north:
        return False
    say(f"Taking DHCP on {north['name']} only, the port that reaches the Gateway Depot.")
    with open(os.open(PIN_NETPLAN, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(pinned_netplan(north["mac"], [n["mac"] for n in ports]))
    run(["netplan", "apply"])
    with open(NORTH_MAC, "w") as f:
        f.write(north["mac"] + "\n")
    return True


def default_route_lines():
    return [l.strip() for l in run(["ip", "-4", "route", "show", "default"]).splitlines() if l.strip()]


def scout():
    stick = json.loads(read(STICK_CONF))
    conf = {"url": stick["url"], "id": str(uuid.uuid4()), "secret": secrets.token_urlsafe(48)}
    # The installed system needs these to keep talking to the service. A
    # late-command copies this file onto the disk.
    os.makedirs(os.path.dirname(LIVE_CONF), exist_ok=True)
    with open(os.open(LIVE_CONF, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(conf, f)

    # A connection that is never answered costs seconds, not the kernel's
    # two minutes. The installer's progress posts have no timeout of
    # their own, and it waits for each one.
    try:
        with open("/proc/sys/net/ipv4/tcp_syn_retries", "w") as f:
            f.write("1\n")
    except OSError:
        pass
    pinned = pin_network(conf["url"])

    svc = Service(conf, STICK_CA)
    say(f"Scout started. Dialling {svc.url}")
    told = False
    while True:
        if not pinned:
            pinned = pin_network(conf["url"])
        try:
            answer = svc.post("/v1/box/scout",
                              {"id": conf["id"], "secret": conf["secret"], "inventory": inventory()})
        except (OSError, ValueError) as err:
            say(f"Cannot reach the Gateway Depot yet ({err}). Trying again.")
            time.sleep(5)
            continue
        if answer.get("state") == "approved":
            with open("/autoinstall.yaml", "w") as f:
                json.dump(answer["autoinstall"], f)
            say("Approved. Installing now.")
            return 0
        if not told:
            say("Waiting for someone to approve this gateway in the Gateway Depot.")
            told = True
        time.sleep(3)


def report(phase):
    conf = json.loads(read(LIVE_CONF))
    Service(conf, STICK_CA).post(f"/v1/box/{conf['id']}/checkin", {"phase": phase}, auth=True)
    return 0


# ---- agent ----

def default_routes():
    """How many IPv4 default routes the gateway has. It should have one,
    through the northbound port. None if the routes cannot be read."""
    try:
        out = subprocess.run(["ip", "-4", "route", "show", "default"],
                             capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    return len([l for l in out.stdout.splitlines() if l.strip()])


def conf_value(name):
    """One setting from gateway.conf, or "" if it is not there."""
    for line in read(f"{ETC}/gateway.conf").splitlines():
        key, _, value = line.partition("=")
        if key == name:
            try:
                return " ".join(shlex.split(value))
            except ValueError:
                return ""
    return ""


def gateway_report():
    ports = dict(line.split("=", 1) for line in read(f"{STATE}/ports").splitlines() if "=" in line)
    k3s = run(["/usr/local/bin/k3s", "--version"]).split()
    return {
        "hostname": os.uname().nodename,
        "nics": nics(),
        "north": ports.get("ENN", ""),
        "south": ports.get("ENS", ""),
        "default_routes": default_routes(),
        "k3s": k3s[2] if len(k3s) > 2 else "",
        # Saying it also tells the service this agent can move it.
        "update_time": conf_value("UPDATE_TIME") or "04:00",
    }


def set_conf(values):
    """Change settings in gateway.conf, keeping the others."""
    path = f"{ETC}/gateway.conf"
    lines = [l for l in read(path).splitlines()
             if l.split("=", 1)[0] not in values]
    for key, value in values.items():
        quoted = "'" + str(value).replace("'", "'\\''") + "'"
        lines.append(f"{key}={quoted}")
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write("\n".join(lines) + "\n")


def run_quiet(cmd):
    """Run a command that writes its own output to the gateway log."""
    return subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode


def run_bootstrap(url, token, ctx):
    """Run the Factory+ bootstrap script with an enrolment token.

    The script is the one the Cluster Manager gives to a person. With a
    token it asks no questions.
    """
    script = "/run/fplus-gw/bootstrap.sh"
    os.makedirs(os.path.dirname(script), exist_ok=True)
    with urllib.request.urlopen(url, timeout=60, context=ctx) as res:
        body = res.read()
    with open(os.open(script, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o700), "wb") as f:
        f.write(body)

    env = {**os.environ,
           "ACS_ENROL_TOKEN": token,
           "KUBECONFIG": "/etc/rancher/k3s/k3s.yaml",
           "PATH": "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}
    try:
        code = run_logged(["/bin/sh", script], env, 30 * 60)
    finally:
        os.unlink(script)
    if code is None:
        gw_log("bootstrap timed out after 30 minutes")
        return 1
    return code


def run_logged(cmd, env, timeout):
    """Run a command, writing each line of its output to the gateway log
    with the time it was written. Gives the exit code, or None if the
    command ran out of time and was killed."""
    # The command runs in a process group of its own, so that a timeout
    # kills whatever it started as well, and nothing is left holding the
    # output open.
    proc = subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            start_new_session=True)
    killed = threading.Event()

    def kill():
        killed.set()
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass

    timer = threading.Timer(timeout, kill)
    timer.start()
    try:
        with open(LOG, "ab") as log:
            for line in proc.stdout:
                log.write(f"{stamp()} ".encode() + line.rstrip(b"\n") + b"\n")
                log.flush()
        code = proc.wait()
    finally:
        timer.cancel()
    return None if killed.is_set() else code


UPDATE_TIME = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")


def update_time_conf(job):
    """The UPDATE_TIME setting a job carries, as a dict for set_conf. A
    job from a service that does not send one leaves the setting alone.
    A bad value is refused here, because gateway.conf with a bad value
    stops every later run of the setup scripts."""
    if "update_time" not in job:
        return {}
    value = str(job["update_time"] or "")
    if value and not UPDATE_TIME.fullmatch(value):
        raise ValueError(f"The update time must be HH:MM, not {value!r}.")
    return {"UPDATE_TIME": value}


def onboard(job, svc):
    k3s = job.get("k3s") or {}
    gc = k3s.get("terminated_pod_gc_threshold", "")
    update = update_time_conf(job)
    if job["mode"] == "join":
        # A control plane joins as a K3s server, with the settings the
        # cluster was created with.
        role = "server" if job.get("role") == "control-plane" else "agent"
        set_conf({"K3S_DEFER": "no", "K3S_MODE": "join", "K3S_ROLE": role,
                  "K3S_POD_GC_THRESHOLD": gc if role == "server" else "",
                  "K3S_URL": job["k3s_url"], "K3S_TOKEN": job["k3s_token"], **update})
    else:
        set_conf({"K3S_DEFER": "no", "K3S_MODE": "create",
                  "K3S_POD_GC_THRESHOLD": gc, **update})

    if run_quiet(["/bin/bash", f"{ROOT}/sh/configure.sh"]) != 0:
        return "Setting up K3s failed. See the log."
    if job["mode"] == "join":
        return None

    code = run_bootstrap(job["bootstrap_url"], job["token"], svc.ctx)
    if code != 0:
        return "The Factory+ bootstrap failed. See the log."
    if job.get("sealing_keys"):
        return restore_sealing_keys(job["sealing_keys"])
    return None


SEALED_NS = "sealed-secrets"
KEY_LABEL = "sealedsecrets.bitnami.com/sealed-secrets-key"


def kubectl(args, stdin=None, timeout=120):
    return subprocess.run(["/usr/local/bin/k3s", "kubectl", *args], input=stdin,
                          capture_output=True, text=True, timeout=timeout)


def gw_log(text):
    with open(LOG, "a") as log:
        log.write(f"{stamp()} fplus-gw: {text}\n")


def restore_sealing_keys(keys, wait=30 * 60):
    """Load the sealing keys of the cluster this gateway took over, so
    the secrets already sealed for that cluster can still be opened.

    The edge cluster chart creates the Sealed Secrets namespace and
    controller, and Helm will not adopt a namespace it did not make, so
    wait for Flux to install them and then add the keys beside the new
    key the controller made. The controller reads its keys when it
    starts, so restart it. The keys never go into the log.
    """
    gw_log(f"Waiting for Sealed Secrets, to load {len(keys)} sealing keys")
    end = time.time() + wait
    while not kubectl(["-n", SEALED_NS, "get", "deployment", "-o", "name"]).stdout.strip():
        if time.time() > end:
            return ("The cluster is running, but Sealed Secrets did not start within "
                    "30 minutes, so the sealing keys were not loaded. Onboard again to retry.")
        time.sleep(10)

    manifest = {"apiVersion": "v1", "kind": "List", "items": [{
        "apiVersion": "v1", "kind": "Secret", "type": "kubernetes.io/tls",
        "metadata": {"name": k["name"], "namespace": SEALED_NS,
                     "labels": {KEY_LABEL: "active"}},
        "data": {"tls.crt": k["crt"], "tls.key": k["key"]},
    } for k in keys]}
    out = kubectl(["apply", "-f", "-"], stdin=json.dumps(manifest))
    if out.returncode != 0:
        gw_log(f"Loading the sealing keys failed: {out.stderr.strip()[:300]}")
        return "The cluster is running, but loading its sealing keys failed. See the log."
    out = kubectl(["-n", SEALED_NS, "rollout", "restart", "deployment"])
    if out.returncode != 0:
        gw_log(f"Restarting Sealed Secrets failed: {out.stderr.strip()[:300]}")
        return "The sealing keys are loaded, but Sealed Secrets did not restart. See the log."
    gw_log(f"Loaded {len(keys)} sealing keys and restarted Sealed Secrets")
    return None


NODE_NAME = re.compile(r"^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$")


def remove_node(node):
    """Remove a dead gateway's node from this cluster, so a replacement
    can join under the same hostname. On a control plane, K3s takes the
    node out of etcd as well. K3s keeps a password for each node name,
    and would refuse the replacement without its removal."""
    if not isinstance(node, str) or not NODE_NAME.match(node):
        raise RuntimeError("That is not a node name.")
    if node == os.uname().nodename:
        raise RuntimeError("A gateway cannot remove itself from its cluster.")
    out = kubectl(["delete", "node", node, "--ignore-not-found", "--wait=true"])
    if out.returncode != 0:
        raise RuntimeError(f"Could not remove {node}: {out.stderr.strip()[:200]}")
    out = kubectl(["-n", "kube-system", "delete", "secret", f"{node}.node-password.k3s",
                   "--ignore-not-found"])
    if out.returncode != 0:
        raise RuntimeError(f"Could not remove the node password of {node}: {out.stderr.strip()[:200]}")
    gw_log(f"Removed {node} from the cluster for its replacement")
    return {}


SERVER_TOKEN = "/var/lib/rancher/k3s/server/token"


def set_update_time(job):
    """Move the time this gateway installs updates, and reboots if one
    needs it. The setup scripts write the timers, and run again safely
    on a gateway in service."""
    update = update_time_conf(job)
    if not update:
        raise ValueError("The job did not say what time to install updates.")
    set_conf(update)
    if run_quiet(["/bin/bash", f"{ROOT}/sh/configure.sh"]) != 0:
        raise RuntimeError("Moving the update time failed. See the log.")
    return {"update_time": update["UPDATE_TIME"]}


def join_token(role="worker"):
    """Give a token that lets one more gateway join this cluster, and
    open the firewall for cluster traffic. A worker gets a short-lived
    bootstrap token. K3s refuses those to a server, which has to read
    the cluster's datastore, so a control plane gets the server token."""
    set_conf({"MULTI_NODE": "yes"})
    if run_quiet(["/bin/bash", f"{ROOT}/sh/configure.sh"]) != 0:
        raise RuntimeError("Could not open the firewall for another gateway. See the log.")
    if role == "control-plane":
        try:
            with open(SERVER_TOKEN) as f:
                token = f.read().strip()
        except OSError as e:
            raise RuntimeError(f"Could not read the K3s server token: {e}") from e
        if not token:
            raise RuntimeError("The K3s server token is empty.")
        return {"token": token}
    out = subprocess.run(
        ["/usr/local/bin/k3s", "token", "create", "--ttl", "1h",
         "--description", "Gateway Depot join"],
        capture_output=True, text=True, timeout=60)
    token = out.stdout.strip().splitlines()[-1] if out.stdout.strip() else ""
    if out.returncode != 0 or not token:
        raise RuntimeError(f"K3s did not make a join token: {out.stderr.strip()[:200]}")
    return {"token": token}


class Job(threading.Thread):
    """A job from the service, run beside the check-in loop so the
    gateway keeps reporting, and sending its log, while the job runs."""

    def __init__(self, job, svc):
        super().__init__(daemon=True)
        self.job = job
        self.svc = svc
        self.result = None

    def run(self):
        done = {"id": self.job.get("id")}
        try:
            if self.job["type"] == "onboard":
                error = onboard(self.job, self.svc)
                if error is None:
                    open(f"{STATE}/onboarded", "w").close()
            elif self.job["type"] == "join-token":
                done["result"] = join_token(self.job.get("role", "worker"))
                error = None
            elif self.job["type"] == "remove-node":
                done["result"] = remove_node(self.job.get("node"))
                error = None
            elif self.job["type"] == "update-time":
                done["result"] = set_update_time(self.job)
                error = None
            else:
                error = f"This gateway does not know the job type {self.job['type']}."
        except Exception as err:  # pylint: disable=broad-except
            error = f"The gateway agent stopped with an error: {err}"
        if error is not None:
            gw_log(f"job failed: {error}")
            done["error"] = error
        done["ok"] = error is None
        self.result = done


def agent():
    conf = json.loads(read(f"{ETC}/depot.json"))
    svc = Service(conf, f"{ETC}/ca.pem")
    os.makedirs(STATE, exist_ok=True)
    # Where in the gateway log we have sent up to, kept across restarts.
    log_pos = int(read(f"{STATE}/agent-log-pos", "0") or 0)
    job = None

    while True:
        if os.path.exists(f"{STATE}/onboarded"):
            phase = "onboarded"
        elif os.path.exists(f"{STATE}/configured"):
            phase = "ready"
        else:
            phase = "configuring"

        new_log = b""
        if os.path.exists(LOG):
            with open(LOG, "rb") as f:
                f.seek(log_pos)
                new_log = f.read(8000)

        done = job.result if job and not job.is_alive() else None
        body = {"phase": phase, "report": gateway_report(),
                "log": new_log.decode(errors="replace"),
                "busy": bool(job and job.is_alive())}
        if done is not None:
            body["job_done"] = done
        try:
            answer = svc.post(f"/v1/box/{conf['id']}/checkin", body, auth=True)
        except (OSError, ValueError) as err:
            say(f"Cannot reach the Gateway Depot ({err}). Trying again.")
            time.sleep(10)
            continue
        log_pos += len(new_log)
        with open(f"{STATE}/agent-log-pos", "w") as f:
            f.write(str(log_pos))

        if done is not None:
            job = None

        new = answer.get("job")
        if new and job is None:
            say(f"Job received: {new.get('type')}")
            job = Job(new, svc)
            job.start()

        # A gateway in service has little to say, so it calls less often.
        # It keeps calling so the list shows it is alive, and so it can be
        # asked for a join token when another gateway joins its cluster.
        time.sleep(30 if phase == "onboarded" and job is None else 5)


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "scout":
        sys.exit(scout())
    if mode == "report":
        sys.exit(report(sys.argv[2]))
    if mode == "agent":
        sys.exit(agent())
    sys.exit("usage: agent.py scout | report <phase> | agent")
