#!/bin/sh

# This folder is frozen at Flux 2.7.5 for edge clusters that have not
# yet been moved to a folder per Flux version. Don't regenerate it.
# For a new Flux version, make a new folder:
#
#   mkdir ../flux-system-v<version>
#   flux install --export >../flux-system-v<version>/gotk-components.yaml
#
# and add the version to ../platform/ladder.yaml.

echo "flux-system is frozen; see the comment in $0" >&2
exit 1
