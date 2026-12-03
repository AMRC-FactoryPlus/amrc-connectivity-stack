# shellcheck shell=bash
# ACS Gateway Depot
# Copyright 2026 University of Sheffield AMRC
#
# Installs K3s and creates or joins the cluster. Sourced by configure.sh.
#
# The K3s versions are pinned in versions.env. A new cluster gets
# K3S_VERSION. When the Gateway Depot onboards a gateway it sets
# K3S_INSTALL_VERSION and K3S_INSTALL_SHA256, so a gateway joining a
# cluster gets the version its control plane runs. The binary comes from
# payload/ if the install media carried one (the shop floor network may
# not reach GitHub), and is downloaded otherwise. Either way its checksum
# must match.

need_root
# shellcheck disable=SC1091
. "$GW_ROOT/versions.env"

arch="$(machine_arch)"
k3s_want="${K3S_INSTALL_VERSION:-$K3S_VERSION}"
k3s_sha="${K3S_INSTALL_SHA256:-}"
if [ -z "$k3s_sha" ]; then
    case "$k3s_want" in
        "$K3S_VERSION") sha_var="K3S_SHA256_${arch}" ;;
        "${K3S_PREVIOUS:-}") sha_var="K3S_PREVIOUS_SHA256_${arch}" ;;
        *) die "versions.env has no checksum for K3s $k3s_want." ;;
    esac
    k3s_sha="${!sha_var}"
fi

sha256_of () { sha256sum "$1" | awk '{print $1}'; }

if [ -n "$REGISTRY_MIRROR" ]; then
    log "Pointing K3s at the container mirror $REGISTRY_MIRROR"
    mkdir -p /etc/rancher/k3s
    cat > /etc/rancher/k3s/registries.yaml <<REGISTRIES
mirrors:
  docker.io:
    endpoint:
      - "$REGISTRY_MIRROR"
    rewrite:
      "(.*)": "docker.io/\$1"
  ghcr.io:
    endpoint:
      - "$REGISTRY_MIRROR"
    rewrite:
      "(.*)": "ghcr.io/\$1"
REGISTRIES
fi

installed="$(/usr/local/bin/k3s --version 2>/dev/null | awk 'NR==1 {print $3}' || true)"

if [ -n "$installed" ] && [ "$installed" != "$k3s_want" ]; then
    # Kubernetes only supports moving up one minor version at a time, so an
    # old gateway cannot jump straight to the pinned version.
    warn "K3s $installed is already installed and this gateway was asked for $k3s_want."
    warn "This script does not change K3s. Upgrade it one minor version at a time, or reinstall the gateway."
elif [ -n "$installed" ] && systemctl is-active --quiet k3s k3s-agent 2>/dev/null; then
    log "K3s $installed is already installed and running"
else
    k3s_tmp="$(mktemp)"
    # The install media may carry more than one version. Take the one
    # with the checksum we want.
    k3s_found=
    for file in "$GW_ROOT"/payload/k3s-"$arch"*; do
        [ -f "$file" ] || continue
        if [ "$(sha256_of "$file")" = "$k3s_sha" ]; then
            k3s_found="$file"
            break
        fi
    done
    if [ -n "$k3s_found" ]; then
        log "Using the K3s $k3s_want binary from the install media"
        cp "$k3s_found" "$k3s_tmp"
    else
        asset=k3s
        [ "$arch" = arm64 ] && asset=k3s-arm64
        log "Downloading K3s $k3s_want"
        curl -fsSL -o "$k3s_tmp" \
            "https://github.com/k3s-io/k3s/releases/download/${k3s_want//+/%2B}/$asset" \
            || die "Could not download K3s. If this network cannot reach GitHub, run stick/fetch.sh on a machine that can and copy payload/ here."
    fi
    echo "$k3s_sha  $k3s_tmp" | sha256sum -c --quiet || die "The K3s $k3s_want binary does not match its checksum."
    install -m 755 "$k3s_tmp" /usr/local/bin/k3s
    rm -f "$k3s_tmp"

    if [ "$K3S_MODE" = create ]; then
        log "Creating a K3s cluster"
        cat > /etc/rancher/k3s/config.yaml <<'CONFIG'
# Written by fplus-gw-configure.
cluster-init: true
disable:
  - traefik
flannel-backend: wireguard-native
write-kubeconfig-mode: "0644"
CONFIG
        INSTALL_K3S_SKIP_DOWNLOAD=true sh "$GW_ROOT/sh/k3s.sh" server
    else
        log "Joining the K3s cluster at $K3S_URL"
        INSTALL_K3S_SKIP_DOWNLOAD=true K3S_URL="$K3S_URL" K3S_TOKEN="$K3S_TOKEN" \
            sh "$GW_ROOT/sh/k3s.sh" agent
    fi
fi

if [ "$K3S_MODE" = create ] && [ -x /usr/local/bin/k3s ]; then
    log "Waiting for the node to be ready"
    for _ in $(seq 1 60); do
        k3s kubectl get nodes 2>/dev/null | grep -q ' Ready ' && break
        sleep 5
    done
    k3s kubectl get nodes 2>/dev/null | grep -q ' Ready ' || die "K3s is installed but the node did not become ready in 5 minutes. See: journalctl -u k3s"
fi
