# syntax=docker/dockerfile:1

ARG base_version
ARG base_prefix=ghcr.io/amrc-factoryplus/acs-base

FROM ${base_prefix}-js-build:${base_version} AS build
USER root
RUN sh -ex <<'SHELL'
    install -d -o node -g node /home/node/app
    mkdir /home/node/lib
SHELL
COPY --from=lib . /home/node/lib/
WORKDIR /home/node/app
USER node
COPY --chown=node package*.json ./
RUN sh -ex <<'SHELL'
    touch /home/node/.npmrc
    npm install --save=false --omit=dev --install-links
SHELL
COPY --chown=node . .
# The gateways are amd64. The K3s versions and their checksums are pinned
# in gateway/versions.env: the release pin, which new clusters get, and
# the ladder entry before it, for joining a cluster that has not moved to
# the pin yet. We serve the binaries to a gateway while it installs, so
# the depot stick does not go out of date.
RUN sh -ex <<'SHELL'
    . ./gateway/versions.env
    get () {
        mkdir -p "k3s/$1"
        wget -O "k3s/$1/k3s-amd64" "https://github.com/k3s-io/k3s/releases/download/$(echo "$1" | sed 's/+/%2B/')/k3s"
        echo "$2  k3s/$1/k3s-amd64" | sha256sum -c
    }
    get "$K3S_VERSION" "$K3S_SHA256_amd64"
    get "$K3S_PREVIOUS" "$K3S_PREVIOUS_SHA256_amd64"
SHELL
# Declare this late: changing an ARG reruns every RUN after it
ARG revision=unknown
RUN sh -ex <<'SHELL'
    echo "export const GIT_VERSION=\"$revision\";" > ./lib/git-version.js
SHELL

FROM ${base_prefix}-js-run:${base_version} AS run
# openssl makes the admin password hash for the Ubuntu installer.
# bash, curl and xorriso build the depot stick (stick/bake.sh).
USER root
RUN apk add --no-cache openssl bash curl xorriso
WORKDIR /home/node
COPY --from=build /home/node/app ./app/
USER node
WORKDIR /home/node/app
CMD node bin/api.js
