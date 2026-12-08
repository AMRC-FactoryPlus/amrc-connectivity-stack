# syntax=docker/dockerfile:1

ARG base_version
ARG base_prefix=ghcr.io/amrc-factoryplus/acs-base

FROM ${base_prefix}-js-build:${base_version} AS build
ARG acs_npm=NO
ARG registry=ghcr.io/amrc-factoryplus
ARG pullpolicy=IfNotPresent

USER root
RUN sh -ex <<'SHELL'
    install -d -o node -g node /home/node/app
    mkdir /home/node/lib
SHELL
COPY --from=lib . /home/node/lib/

WORKDIR /home/node/app
USER node
COPY package*.json ./
RUN sh -ex <<'SHELL'
    touch /home/node/.npmrc
    npm install --save=false --install-links
SHELL
COPY --chown=node . .
# Declare these late: changing an ARG reruns every RUN after it
ARG revision=unknown
ARG tag=latest
RUN sh -ex <<'SHELL'
    echo "export const GIT_VERSION=\"$revision\";" > ./lib/git-version.js
    printf 'export const REGISTRY = "%s";\nexport const TAG = "%s";\n' \
        "$registry" "$tag" > ./lib/release.js

    sed -i -e"s!%%TAG%%!${tag}!g" \
        -e"s!%%REGISTRY%%!${registry}!g" \
        -e"s!%%PULLPOLICY%%!${pullpolicy}!g" \
        charts/edge-agent/values.yaml \
        charts/edge-cluster/values.yaml \
        charts/opcua-server/values.yaml \

SHELL
FROM ${base_prefix}-js-run:${base_version} AS run
# Copy across from the build container.
WORKDIR /home/node/app
COPY --from=build /home/node/app ./
USER node
CMD node bin/update.js
