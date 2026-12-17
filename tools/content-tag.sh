#!/bin/sh
# ACS release tooling
# Print the content tag for an ACS image
# Copyright 2026 University of Sheffield
#
# Every release builds every image and tags it with the release version,
# and the chart points every pod at that tag. So every upgrade restarts
# every pod, even one whose image has not changed. For the MQTT broker
# and the KDC a restart costs data: clients disconnect, and the broker
# cannot authenticate anyone while the KDC is down. A restart of any
# other service has a cost too: the Directory, for one, forgets which
# Sparkplug nodes it has seen and asks every node to rebirth.
#
# A content tag names an image by what it was built from instead: the
# git trees of its source directories and the digests of its base
# images. A release that changes none of those gives the same content
# tag, the chart renders the same pod spec, and Kubernetes leaves the
# pod running. A changed base image digest gives a new tag, so security
# updates in the base image still reach sites.
#
# The edge images (the Edge Agent, its drivers, and the services every
# edge cluster runs) have content tags too. Service setup hands them to
# the edge Helm charts, so an upgrade that doesn't change an Edge Agent
# or its drivers doesn't restart it, and the agent doesn't lose data.
#
# Usage:
#   tools/content-tag.sh SERVICE    print SERVICE's content tag, or
#                                   nothing if SERVICE has none
#   tools/content-tag.sh --images   list "SERVICE DIRECTORY..." for
#                                   every image that has a content tag
#
# Run it from the top of a git checkout. It hashes committed content
# (HEAD), not the working tree. Base image digests are read from the
# registry with `docker buildx imagetools`; set CONTENT_TAG_DIGEST to a
# command to read them another way (the tests use this).
#
# A Dockerfile may build FROM a variable, such as
# `${base_prefix}-js-run:${base_version}`. The variable is an ARG
# declared before the first FROM: its value is the one given in
# CONTENT_TAG_ARGS ("name=value name=value"), which must match the build
# args the release build passes, or else the ARG's default. An ARG's
# default may use earlier ARGs. A variable with no value stops the
# script, because the base image is unknown. An entry written
# "SERVICE:name=value" applies to that image only and wins over a plain
# one: acs-ingest builds from the Elixir base images, whose version is
# not the JS images' version.

set -e

# The images with content tags: the service directory, which is also
# the image's repository name, and every other directory the image is
# built from. A directory missing from this list would let a change to
# it ship without a new tag, so list everything the Dockerfile or the
# build reads. tools/content-tag-test.sh checks the Dockerfiles' lib
# copies and the poms' in-tree dependencies against this list.
#
# Every image the chart runs as a long-lived service is here. The two
# that only run in service setup's Job, acs-service-setup and
# edge-helm-charts, are not, because the Job runs on every upgrade
# anyway.
images () {
    cat <<IMAGES
acs-admin lib/js-derived-metrics lib/js-json-schema-ref-parser lib/js-rx-client lib/js-rx-util lib/js-service-client lib/js-sparkplug-app
acs-auth lib/js-gssapi lib/js-pg-client lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-briefcase lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-client
acs-cluster-manager lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-cmdesc lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-configdb lib/js-gssapi lib/js-pg-client lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-data-access lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-directory lib/js-gssapi lib/js-pg-client lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-files lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-gateway-depot lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-git lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-i3x lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-api lib/js-service-client
acs-keycloak acs-keycloak-spi lib/java-base-pom lib/java-service-client
acs-metadb lib/java-base-pom lib/java-service-client
acs-placement-watcher lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-client
acs-user-admin lib/py-python-kadmv lib/py-service-client
acs-visualiser lib/js-service-client
acs-mqtt lib/java-base-pom lib/java-service-client
acs-identity
acs-krb-keys-operator lib/py-python-kadmv lib/py-service-client
acs-krb-utils
acs-ingest lib/ex-service-client lib/ex-sparkplug lib/erl-kerlberos
acs-edge lib/edge-scout-schemas lib/js-derived-metrics lib/js-service-client
acs-edge-sync lib/js-gssapi lib/js-rx-client lib/js-rx-util lib/js-service-client
acs-monitor lib/js-gssapi lib/js-rx-util lib/js-service-client lib/js-sparkplug-app
acs-opcua-server-edge lib/js-gssapi lib/js-service-client
edge-ads lib/js-edge-driver
edge-bacnet lib/js-edge-driver
edge-ftp lib/js-edge-driver
edge-modbus lib/js-edge-driver
edge-openprotocol lib/js-edge-driver
edge-pathfindr lib/js-edge-driver
edge-rtde lib/js-edge-driver
edge-sim lib/js-edge-driver
edge-test lib/js-edge-driver
edge-tplink-smartplug lib/js-edge-driver
edge-focas lib/rs-edge-driver
edge-mqtt lib/rs-edge-driver
edge-opcua lib/rs-edge-driver
edge-rest lib/rs-edge-driver
edge-test-rs lib/rs-edge-driver
edge-udp lib/rs-edge-driver
IMAGES
}

digest () {
    if [ -n "$CONTENT_TAG_DIGEST" ]
    then
        $CONTENT_TAG_DIGEST "$1"
        return
    fi
    for attempt in 1 2 3
    do
        if out="$(docker buildx imagetools inspect "$1" \
            --format '{{json .Manifest.Digest}}')"
        then
            echo "$out" | tr -d '"'
            return
        fi
        [ "$attempt" = 3 ] || sleep $((attempt * 5))
    done
    echo "content-tag: cannot read the digest of $1" >&2
    return 1
}

# The external images a Dockerfile builds FROM. A FROM that names an
# earlier stage is not external and is skipped. ${name} in a FROM is
# replaced by the ARG's value, from CONTENT_TAG_ARGS or the ARG's
# default; one with no value is left in, and the caller stops on it.
base_images () {
    awk -v args="${CONTENT_TAG_ARGS:-}" -v service="$2" '
        BEGIN {
            n = split(args, arg, " ")
            for (i = 1; i <= n; i++) {
                eq = index(arg[i], "=")
                if (!eq) continue
                name = substr(arg[i], 1, eq - 1)
                colon = index(name, ":")
                if (colon) {
                    if (substr(name, 1, colon - 1) != service) continue
                    name = substr(name, colon + 1)
                    scoped[name] = 1
                }
                else if (name in scoped) continue
                given[name] = substr(arg[i], eq + 1)
            }
        }
        toupper($1) == "ARG" && !from {
            eq = index($2, "=")
            name = eq ? substr($2, 1, eq - 1) : $2
            if (name in given) value[name] = given[name]
            else if (eq) value[name] = substr($2, eq + 1)
        }
        toupper($1) == "FROM" {
            from = 1
            image = ""
            for (i = 2; i <= NF; i++) {
                if ($i ~ /^--/) continue
                if (image == "") image = $i
                else if (toupper($i) == "AS" && i < NF) stage[tolower($(i + 1))] = 1
            }
            # Repeat, so a variable whose value names another resolves.
            for (pass = 0; pass < 5 && index(image, "${"); pass++)
                for (name in value) gsub("\\$\\{" name "\\}", value[name], image)
            if (!(tolower(image) in stage)) print image
        }
    ' "$1" | LC_ALL=C sort -u
}

if [ "$1" = "--images" ]
then
    images
    exit 0
fi

service="$1"
if [ -z "$service" ]
then
    echo "usage: $0 SERVICE | --images" >&2
    exit 2
fi

paths="$(images | awk -v s="$service" '$1 == s')"
[ -n "$paths" ] || exit 0

# Each line names one input. The tag is a hash of all of them. The
# variables are assigned one at a time so a failed git or registry
# lookup stops the script instead of hashing an empty string.
inputs=""
for path in $paths
do
    tree="$(git rev-parse "HEAD:$path")"
    inputs="$inputs
tree $path $tree"
done
for image in $(base_images "$service/Dockerfile" "$service")
do
    case "$image" in
        *'$'*)
            echo "content-tag: $service builds FROM $image; set its variables in CONTENT_TAG_ARGS" >&2
            exit 1 ;;
    esac
    sum="$(digest "$image")"
    [ -n "$sum" ]
    inputs="$inputs
base $image $sum"
done

if command -v sha256sum >/dev/null
then
    hash="$(printf '%s\n' "$inputs" | sha256sum)"
else
    hash="$(printf '%s\n' "$inputs" | shasum -a 256)"
fi
echo "src-$(echo "$hash" | cut -c1-12)"
