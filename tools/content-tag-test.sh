#!/bin/sh
# ACS release tooling
# Check that content tags change exactly when an image's inputs change
# Copyright 2026 University of Sheffield
#
# Runs tools/content-tag.sh in a scratch git repository laid out like
# this one, with the registry lookup replaced by a file of digests. Then
# checks the list of images and their directories against this
# repository's Dockerfiles and poms, so a new build input can't ship
# without changing the tag.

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
    lib/js-service-client acs-auth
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
echo 'x' > acs-auth/index.js

cat > digests <<'DIGESTS'
hivemq/hivemq-ce:2025.5 sha256:1111
alpine sha256:2222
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
same "an image without a content tag prints nothing" "$(tag acs-auth)" ""

echo 'y' > acs-auth/index.js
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


# The rest checks the real tree.
cd "$repo"

# A lib/java-* project's own artifactId, outside its <parent> block.
artifact () {
    awk '/<parent>/ { p = 1 } /<\/parent>/ { p = 0; next }
        !p && /<artifactId>/ { gsub(/.*<artifactId>|<\/artifactId>.*/, ""); print; exit }' "$1"
}

"$here/content-tag.sh" --images > "$tmp/images"
while read -r service dirs
do
    listed=" $service $dirs "
    need () {
        case "$listed" in
            *" $1 "*) ;;
            *) echo "FAIL $service reads $1 ($2), which is not in its content-tag.sh list"; echo x > "$tmp/fail" ;;
        esac
    }

    # Dockerfile inputs. Copies from the lib context name a lib
    # directory. Any other --from must be a stage of the same file:
    # an external image or context would not be hashed.
    stages=" $(awk 'toupper($1) == "FROM" { for (i = 2; i < NF; i++) if (toupper($i) == "AS") print tolower($(i + 1)) }' \
        "$service/Dockerfile" | tr '\n' ' ') "
    awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^--(from|mount)=/) print $i, $(i + 1) }' "$service/Dockerfile" \
    | while read -r flag arg
    do
        case "$flag" in
            --from=lib) need "lib/$arg" "Dockerfile COPY --from=lib" ;;
            --from=*)
                case "$stages" in
                    *" $(echo "${flag#--from=}" | tr 'A-Z' 'a-z') "*) ;;
                    *) echo "FAIL $service copies from ${flag#--from=}, which content tags do not hash"; echo x > "$tmp/fail" ;;
                esac ;;
            --mount=*from=*) echo "FAIL $service mounts from another image or context ($flag), which content tags do not hash"; echo x > "$tmp/fail" ;;
        esac
    done
    if awk 'toupper($1) == "FROM"' "$service/Dockerfile" | grep -q '\$'
    then
        echo "FAIL $service builds FROM a variable, whose digest content-tag.sh cannot look up"; failed=1
    fi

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
[ "$failed" = 0 ] && echo "ok every listed image's lib copies and in-tree poms are in its list"

exit $failed
