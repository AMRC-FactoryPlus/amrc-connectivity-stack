#!/bin/sh
# ACS release tooling
# Check that content tags change exactly when an image's inputs change
# Copyright 2026 University of Sheffield
#
# Runs tools/content-tag.sh in a scratch git repository laid out like
# this one, with the registry lookup replaced by a file of digests. Then
# checks the list of images and their directories against this
# repository's Dockerfiles, poms, package.json files and Cargo.toml
# files, so a new build input can't ship without changing the tag.

set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cd "$tmp"
git init -q .
git config user.email test@example.com
git config user.name test

mkdir -p acs-mqtt lib/java-base-pom lib/java-service-client \
    acs-krb-keys-operator lib/py-service-client lib/py-python-kadmv \
    lib/js-service-client acs-service-setup acs-edge lib/edge-scout-schemas
echo 'FROM hivemq/hivemq-ce:2025.5' > acs-mqtt/Dockerfile
echo 'class Auth {}' > acs-mqtt/Auth.java
echo '<project/>' > lib/java-base-pom/pom.xml
echo '<project/>' > lib/java-service-client/pom.xml
cat > acs-krb-keys-operator/Dockerfile <<'DOCKERFILE'
FROM --platform=$BUILDPLATFORM alpine AS build
FROM alpine
FROM build AS final
DOCKERFILE
echo 'x' > lib/py-service-client/setup.py
echo 'x' > lib/py-python-kadmv/setup.py
echo 'x' > lib/js-service-client/index.js
echo 'x' > acs-service-setup/index.js

cat > acs-edge/Dockerfile <<'DOCKERFILE'
ARG base_version
ARG base_prefix=ghcr.io/amrc-factoryplus/acs-base
FROM ${base_prefix}-js-build:${base_version} AS build
ARG not_global=nope
FROM ${base_prefix}-js-run:${base_version}
DOCKERFILE
echo 'x' > acs-edge/index.js
mkdir -p acs-ingest lib/ex-service-client lib/ex-sparkplug lib/erl-kerlberos
cat > acs-ingest/Dockerfile <<'DOCKERFILE'
ARG base_version
ARG base_prefix=ghcr.io/amrc-factoryplus/acs-base
ARG acs_build=${base_prefix}-ex-build:${base_version}
FROM ${acs_build} AS build
DOCKERFILE
for d in acs-ingest lib/ex-service-client lib/ex-sparkplug lib/erl-kerlberos; do echo x > $d/x; done
echo 'x' > lib/edge-scout-schemas/index.js
mkdir -p lib/js-derived-metrics
echo 'x' > lib/js-derived-metrics/index.js

cat > digests <<'DIGESTS'
hivemq/hivemq-ce:2025.5 sha256:1111
alpine sha256:2222
ghcr.io/amrc-factoryplus/acs-base-js-build:v1 sha256:4444
ghcr.io/amrc-factoryplus/acs-base-js-run:v1 sha256:5555
ghcr.io/amrc-factoryplus/acs-base-js-build:v2 sha256:6666
ghcr.io/amrc-factoryplus/acs-base-js-run:v2 sha256:7777
other/acs-base-js-build:v1 sha256:4444
other/acs-base-js-run:v1 sha256:5555
ghcr.io/amrc-factoryplus/acs-base-ex-build:e1 sha256:8888
DIGESTS
cat > digest.sh <<'SCRIPT'
#!/bin/sh
awk -v i="$1" '$1 == i { print $2 }' "$(dirname "$0")/digests"
SCRIPT
chmod +x digest.sh
export CONTENT_TAG_DIGEST="$tmp/digest.sh"

git add -A && git commit -qm base

tag () { "$here/content-tag.sh" "$1"; }
commit () { git add -A && git commit -qm "$1"; }

failed=0
same () { if [ "$2" = "$3" ]; then echo "ok $1"; else echo "FAIL $1: $2 != $3"; failed=1; fi; }
differ () { if [ "$2" != "$3" ]; then echo "ok $1"; else echo "FAIL $1: both $2"; failed=1; fi; }

mqtt=$(tag acs-mqtt)
krb=$(tag acs-krb-keys-operator)
case "$mqtt" in
    src-????????????) echo "ok tag looks like src-<12 hex>" ;;
    *) echo "FAIL tag looks wrong: $mqtt"; failed=1 ;;
esac
same "an image without a content tag prints nothing" "$(tag acs-service-setup)" ""

echo 'y' > acs-service-setup/index.js
echo 'y' > lib/js-service-client/index.js
commit "unrelated change"
same "an unrelated change keeps the tag" "$(tag acs-mqtt)" "$mqtt"
same "an unrelated lib change keeps the tag" "$(tag acs-krb-keys-operator)" "$krb"

echo 'only in the working tree' >> acs-mqtt/Auth.java
same "uncommitted changes are not hashed" "$(tag acs-mqtt)" "$mqtt"
git checkout -q -- acs-mqtt

echo 'class Auth { int x; }' > acs-mqtt/Auth.java
commit "broker change"
new=$(tag acs-mqtt)
differ "a change to the service changes the tag" "$new" "$mqtt"
mqtt=$new

echo '<project><v/></project>' > lib/java-service-client/pom.xml
commit "lib change"
new=$(tag acs-mqtt)
differ "a change to a listed lib changes the tag" "$new" "$mqtt"
mqtt=$new

echo 'z' > lib/py-python-kadmv/setup.py
commit "py lib change"
new=$(tag acs-krb-keys-operator)
differ "a change to the operator's lib changes its tag" "$new" "$krb"
krb=$new

sed -i.bak 's/1111/3333/' digests
differ "a new base image digest changes the tag" "$(tag acs-mqtt)" "$mqtt"
sed -i.bak 's/3333/1111/' digests
same "the old digest gives the old tag back" "$(tag acs-mqtt)" "$mqtt"

sed -i.bak 's/^alpine .*//' digests
if tag acs-krb-keys-operator >/dev/null 2>&1
then
    echo "FAIL a base image with no digest must fail"; failed=1
else
    echo "ok a base image with no digest fails"
fi

# Variables in FROM come from CONTENT_TAG_ARGS or the ARG defaults.
if tag acs-edge >/dev/null 2>&1
then
    echo "FAIL a FROM variable with no value must fail"; failed=1
else
    echo "ok a FROM variable with no value fails"
fi
edge=$(CONTENT_TAG_ARGS="base_version=v1" tag acs-edge)
case "$edge" in
    src-????????????) echo "ok a FROM variable from CONTENT_TAG_ARGS resolves" ;;
    *) echo "FAIL acs-edge has no tag with base_version=v1: $edge"; failed=1 ;;
esac
same "an unrelated build arg keeps the tag" \
    "$(CONTENT_TAG_ARGS="unused=1 base_version=v1" tag acs-edge)" "$edge"
differ "a new base version changes the tag" \
    "$(CONTENT_TAG_ARGS="base_version=v2" tag acs-edge)" "$edge"
differ "an overridden ARG default changes the tag" \
    "$(CONTENT_TAG_ARGS="base_version=v1 base_prefix=other/acs-base" tag acs-edge)" "$edge"
same "a build arg for another image is ignored" \
    "$(CONTENT_TAG_ARGS="base_version=v1 acs-other:base_version=v2" tag acs-edge)" "$edge"
same "a build arg for this image wins, in either order" \
    "$(CONTENT_TAG_ARGS="base_version=v1 acs-edge:base_version=v2" tag acs-edge)" \
    "$(CONTENT_TAG_ARGS="acs-edge:base_version=v2 base_version=v1" tag acs-edge)"
differ "a build arg for this image is used" \
    "$(CONTENT_TAG_ARGS="base_version=v1 acs-edge:base_version=v2" tag acs-edge)" "$edge"
case "$(CONTENT_TAG_ARGS="base_version=v1 acs-ingest:base_version=e1" tag acs-ingest)" in
    src-????????????) echo "ok an ARG whose default names other ARGs resolves" ;;
    *) echo "FAIL acs-ingest's nested ARG did not resolve"; failed=1 ;;
esac
same "the tags of images without FROM variables ignore CONTENT_TAG_ARGS" \
    "$(CONTENT_TAG_ARGS="base_version=v1" tag acs-mqtt)" "$mqtt"


# The rest checks the real tree.
cd "$repo"

# The in-tree npm packages a package depends on, as directories from
# the top of the repository, following their own dependencies too.
# npm installs file: dependencies (and bare relative paths) from lib.
npm_deps () {
    node -e '
        const fs = require("fs"), path = require("path");
        const seen = new Set();
        const walk = dir => {
            const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json")));
            for (const k of ["dependencies", "optionalDependencies", "peerDependencies"])
                for (const v of Object.values(pj[k] ?? {})) {
                    const p = v.startsWith("file:") ? v.slice(5)
                        : /^\.\.?\//.test(v) ? v : null;
                    if (!p) continue;
                    const abs = path.resolve(dir, p);
                    const rel = path.relative(process.cwd(), abs);
                    if (seen.has(rel)) continue;
                    seen.add(rel);
                    walk(abs);
                }
        };
        walk(process.argv[1]);
        console.log([...seen].join("\n"));
    ' "$1"
}

# The base images are looked up with the build args the release build
# gives content-tag.sh, in publish.yml. Every step there must give the
# same ones, or the build and the chart work out different tags.
release_args="$(sed -nE 's/.*(content-tag-args|CONTENT_TAG_ARGS): *(.*)$/\2/p' \
    .github/workflows/publish.yml | sort -u)"
case "$(echo "$release_args" | grep -c .)" in
    1) ;;
    *) echo "FAIL publish.yml gives content-tag.sh different build args:" $release_args; failed=1
       release_args="$(echo "$release_args" | head -1)" ;;
esac
# Fill in the workflow's own env, such as ${{ env.BASE_JS_VERSION }}.
for var in $(echo "$release_args" | grep -o '\${{ *env\.[A-Z_]* *}}' | sed 's/.*env\.\([A-Z_]*\).*/\1/' | sort -u)
do
    val="$(sed -n "s/^  $var: *//p" .github/workflows/publish.yml)"
    release_args="$(echo "$release_args" | sed "s/\${{ *env\.$var *}}/$val/g")"
done

# A lib/java-* project's own artifactId, outside its <parent> block.
artifact () {
    awk '/<parent>/ { p = 1 } /<\/parent>/ { p = 0; next }
        !p && /<artifactId>/ { gsub(/.*<artifactId>|<\/artifactId>.*/, ""); print; exit }' "$1"
}

"$here/content-tag.sh" --images > "$tmp/images"
while read -r service dirs
do
    # A listed directory covers everything under it.
    need () {
        for d in $service $dirs
        do
            case "$1" in "$d"|"$d"/*) return ;; esac
        done
        echo "FAIL $service reads $1 ($2), which is not in its content-tag.sh list"; echo x > "$tmp/fail"
    }

    # Dockerfile inputs. Copies from the lib context name a lib
    # directory, and a bind mount of lib reads the package.json's
    # in-tree dependencies from it. The spi context is the Keycloak
    # SPI's directory. Any other --from must be a stage of the same
    # file: an external image or context would not be hashed.
    stages=" $(awk 'toupper($1) == "FROM" { for (i = 2; i < NF; i++) if (toupper($i) == "AS") print tolower($(i + 1)) }' \
        "$service/Dockerfile" | tr '\n' ' ') "
    # The argument printed with a flag is the first word after it that
    # isn't another flag: the source of a COPY.
    awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^--(from|mount)=/) {
            for (j = i + 1; j < NF && $j ~ /^--/; j++) ;
            print $i, $j } }' "$service/Dockerfile" \
    | while read -r flag arg
    do
        case "$flag" in
            --from=lib)
                case "$arg" in
                    .|./)
                        # All of lib is copied, and npm installs the
                        # package.json's in-tree dependencies from it.
                        if [ -f "$service/package.json" ]
                        then
                            for dep in $(npm_deps "$service")
                            do
                                need "$dep" "package.json dependency"
                            done
                        else
                            echo "FAIL $service copies all of lib with no package.json to say what it uses"; echo x > "$tmp/fail"
                        fi ;;
                    *) need "lib/${arg%/}" "Dockerfile COPY --from=lib" ;;
                esac ;;
            --from=spi) need acs-keycloak-spi "Dockerfile COPY --from=spi" ;;
            --mount=*from=lib,*|--mount=*from=lib)
                if [ -f "$service/package.json" ]
                then
                    for dep in $(npm_deps "$service")
                    do
                        need "$dep" "package.json dependency"
                    done
                else
                    echo "FAIL $service mounts lib with no package.json to say what it uses"; echo x > "$tmp/fail"
                fi ;;
            --from=*)
                case "$stages" in
                    *" $(echo "${flag#--from=}" | tr 'A-Z' 'a-z') "*) ;;
                    *) echo "FAIL $service copies from ${flag#--from=}, which content tags do not hash"; echo x > "$tmp/fail" ;;
                esac ;;
            --mount=*from=*) echo "FAIL $service mounts from another image or context ($flag), which content tags do not hash"; echo x > "$tmp/fail" ;;
        esac
    done
    if ! CONTENT_TAG_ARGS="$release_args" CONTENT_TAG_DIGEST=echo \
        "$here/content-tag.sh" "$service" >/dev/null
    then
        echo "FAIL $service has a base image content-tag.sh cannot name with the release build args ($release_args)"; echo x > "$tmp/fail"
    fi

    # In-tree Mix path dependencies, of the service and every listed
    # directory.
    for dir in $service $dirs
    do
        [ -f "$dir/mix.exs" ] || continue
        for rel in $(sed -n 's/.*path: *"\(\.\.[^"]*\)".*/\1/p' "$dir/mix.exs")
        do
            need "$(cd "$dir/$rel" && pwd | sed "s|^$repo/||")" "$dir/mix.exs path dependency"
        done
    done

    # In-tree Cargo path dependencies, of the service and every listed
    # directory.
    for dir in $service $dirs
    do
        [ -f "$dir/Cargo.toml" ] || continue
        for rel in $(sed -n 's/.*path *= *"\(\.\.[^"]*\)".*/\1/p' "$dir/Cargo.toml")
        do
            need "$(cd "$dir/$rel" && pwd | sed "s|^$repo/||")" "$dir/Cargo.toml path dependency"
        done
    done

    # In-tree Maven projects: a parent by relativePath, or a dependency
    # on one of lib/java-*. Checked for the service and every listed
    # directory, so a listed lib's own in-tree dependencies count.
    for dir in $service $dirs
    do
        [ -f "$dir/pom.xml" ] || continue
        for rel in $(sed -n 's/.*<relativePath>\(.*\)<\/relativePath>.*/\1/p' "$dir/pom.xml")
        do
            need "$(cd "$dir/$rel" && pwd | sed "s|^$repo/||")" "$dir/pom.xml parent"
        done
        for lib in lib/java-*
        do
            [ -f "$lib/pom.xml" ] && [ "$lib" != "$dir" ] || continue
            if grep -q "<artifactId>$(artifact "$lib/pom.xml")</artifactId>" "$dir/pom.xml"
            then
                need "$lib" "$dir/pom.xml dependency"
            fi
        done
    done
done < "$tmp/images"
[ -f "$tmp/fail" ] && failed=1
[ "$failed" = 0 ] && echo "ok every listed image's lib copies and in-tree dependencies are in its list"

exit $failed
