#!/bin/sh
# ACS Edge Agent
# Split-driver cluster rig: the mock image's entrypoint
# Copyright 2026 University of Sheffield
#
#   rig <command> [args...]
#
# Commands: run-mocks, make-rig, load, remove, check, scenario, local,
# write, batched, and for the Edge Agent demo load-demo, demo and
# demo-manifests. See acs-edge/tests/rig/RUNBOOK.md.

set -e
cmd="$1"
case "$cmd" in
    run-mocks|make-rig|load|remove|check|scenario|local|write|batched|load-demo)
        file="$cmd" ;;
    demo)           file=demo-run ;;
    demo-manifests) file=demo/manifests ;;
    *)
        echo "Usage: rig run-mocks|make-rig|load|remove|check|scenario|local|write|batched|load-demo|demo|demo-manifests [args...]" >&2
        exit 2
        ;;
esac
shift
exec node /usr/app/build/tests/rig/"$file".js "$@"
