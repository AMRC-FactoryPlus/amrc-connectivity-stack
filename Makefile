# AMRC Connectivity Stack Top-level Makefile
#
# All Makefiles in this repo use POSIX make syntax. Please restrict any
# use of extensions to those supported by both GNU make and
# https://frippery.org/make, used on Windows.
#
# To build the whole of ACS using this Makefile, run `make` from this
# directory. On Windows you can use WSL, the GNU make from Cygwin,
# MingW32 or installed with Git for Windows, or busybox from
# https://frippery.org/busybox. The last is the simplest to set up.
#
# Create a file `config.mk` in this directory to configure the build.
# This has `variable=value` lines; there is no quoting, the value
# continues to the end of the line. Useful config variables are:
#
# registry	Choose the container registry to push images to.
# This defaults to GHCR, which you won't be able to push to.
#
# version	Choose the version part of the image tags.
# This defaults to the latest Git tag (`git describe --tags --abbrev=0`).
# The image tag is `version` followed by `suffix`, so setting `tag`
# itself in config.mk has no effect.
#
# base_version	The version of the ACS base images.
# These are not usually built by ACS builds. Set it to BASE_JS_VERSION
# from .github/workflows/publish.yml (`v4.1.0`) for JavaScript and
# PostgreSQL services, and to BASE_EX_VERSION (`v1.0.0`) for Elixir
# services. Set the Elixir value in the Elixir component's own
# `config.mk`, because the two differ.
#
# helm.version	The version to use for the Helm chart.
# Use this if `tag` ends up as an invalid semver; Helm is strict here.
#
# platform	Restrict the platforms to build for.
# You probably want `linux/amd64` to save time.
#
# You can also run `make` in any subdir to build just that image. This
# still reads `config.mk` at the top level.

top=.
include ${top}/mk/acs.init.mk

# lib must come first. Other subdirs depend on it.
subdirs+= lib

subdirs+= acs-admin
subdirs+= acs-auth
subdirs+= acs-briefcase
subdirs+= acs-cluster-manager
subdirs+= acs-cmdesc
subdirs+= acs-configdb
subdirs+= acs-data-access
subdirs+= acs-directory
subdirs+= acs-edge
subdirs+= acs-edge-sync
subdirs+= acs-files
subdirs+= acs-gateway-depot
subdirs+= acs-git
subdirs+= acs-identity
subdirs+= acs-i3x
subdirs+= acs-ingest
subdirs+= acs-keycloak
subdirs+= acs-krb-keys-operator
subdirs+= acs-krb-utils
subdirs+= acs-metadb
subdirs+= acs-monitor
subdirs+= acs-mqtt
subdirs+= acs-opcua-server-edge
subdirs+= acs-placement-watcher
subdirs+= acs-service-setup
subdirs+= acs-user-admin
subdirs+= acs-visualiser
subdirs+= deploy
subdirs+= edge-bacnet
subdirs+= edge-ftp
subdirs+= edge-helm-charts
subdirs+= edge-modbus
subdirs+= edge-pathfindr
subdirs+= edge-sim
subdirs+= edge-test
subdirs+= edge-tplink-smartplug


include ${mk}/acs.subdirs.mk
