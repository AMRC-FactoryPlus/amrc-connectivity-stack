# syntax=docker/dockerfile:1
# The line above must be the first line in the file!

ARG base_version
ARG base_prefix=ghcr.io/amrc-factoryplus/acs-base

FROM ${base_prefix}-js-build:${base_version} AS ts-compiler
# This ARG must go here, in the image that uses it, or it isn't
# available to the shell scripts. Don't ask me why...
ARG acs_npm=NO

USER root
RUN <<'SHELL'
    set -e
    install -d -o node /home/node /home/node/app
SHELL
# The file: dependencies (../lib/*) resolve to /home/node/lib, and
# --install-links copies them into node_modules, so the later stages
# don't need lib.
COPY --from=lib --chown=node . /home/node/lib/
USER node
# The derived metrics library is TypeScript. Compile it here so that
# --install-links copies its ES module build in with its source.
WORKDIR /home/node/lib/js-derived-metrics
RUN <<'SHELL'
    set -e
    npm install --no-audit --no-fund
    npm run build
SHELL
WORKDIR /home/node/app
COPY --chown=node package.json ./
RUN <<'SHELL'
    set -e
    touch /home/node/.npmrc
    if [ "${acs_npm}" != NO ]
    then
        echo "SETTING NPM REGISTRY TO ${acs_npm}" >&2
        npm config set @amrc-factoryplus:registry "${acs_npm}"
    fi
    npm install --save=false --install-links
SHELL

COPY --chown=node . ./
# Declare this late: changing an ARG reruns every RUN after it
ARG revision=unknown
RUN <<'SHELL'
    set -e
    echo "export const GIT_VERSION=\"$revision\";" > ./lib/git-version.js

    npm run clean
    npm run build
SHELL

FROM ${base_prefix}-js-build:${base_version} AS util-build
USER root
RUN <<'SHELL'
    set -e
    # Are these necessary?
    apk upgrade --update-cache --available
    apk add openssl
    rm -rf /var/cache/apk/*
    install -d -o node /home/node /home/node/app
SHELL
# Take lib from the compiler stage, which holds the derived metrics
# library's build.
COPY --from=ts-compiler --chown=node /home/node/lib /home/node/lib/
USER node
WORKDIR /home/node/app
COPY --chown=node --from=ts-compiler /home/node/.npmrc /home/node
COPY --chown=node --from=ts-compiler /home/node/app/package*.json ./
RUN npm install --save=false --only=production --install-links
# Fail the build if Node can't load the rule library as installed.
RUN node --input-type=module -e 'import { ENGINE_VERSION } from "@amrc-factoryplus/derived-metrics"; if (ENGINE_VERSION !== 1) process.exit(1);'
COPY --chown=node --from=ts-compiler /home/node/app/build ./

FROM ${base_prefix}-js-run:${base_version}
USER root
RUN <<'SHELL'
    set -e
    apk upgrade --update-cache --available
    apk add openssl
    rm -rf /var/cache/apk/*
SHELL
WORKDIR /usr/app
# This copy leaves the app files owned as root, i.e. read-only to the
# running application. This is a Good Thing.
COPY --from=util-build /home/node/app ./
USER node
CMD [ "node", "--es-module-specifier-resolution=node", "app.js" ]
