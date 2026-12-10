# Reference

Operators and developers use the reference to look up Helm values, hostnames, components, protocols, terms and release notes. The reference describes what ACS does, without the steps for doing a task.

For a task, start from the [guides](../guides/README.md). To learn how ACS works, read the [concepts](../concepts/README.md).

## Installing and running ACS

| Page | What it covers |
|---|---|
| [Helm values](helm-values.md) | The Helm chart values an operator usually sets, with their defaults, grouped by area. |
| [Hostnames and ports](hostnames-and-ports.md) | Every hostname the chart serves, every port it opens, and what needs to reach what. |
| [Release notes](release-notes.md) | What changed in ACS v7.20.0 and earlier releases, and what to do when you upgrade. Later releases have their notes on the GitHub releases page. |

## Components and drivers

| Page | What it covers |
|---|---|
| [Components](components.md) | Every component directory in the repository, with its type, status, language and README. |
| [Drivers](drivers.md) | Every edge driver, with its protocol, language, Edge Scout support, status and first release. |

## Interfaces

| Page | What it covers |
|---|---|
| [Authentication reference](authentication.md) | How clients authenticate to ACS: the HTTP header schemes, Keycloak clients and token claims, endpoints and MQTT credentials. |
| [Edge management reference](edge-management.md) | The ConfigDB applications, Kubernetes custom resources and Cluster Manager routes that edge management uses. |
| [Edge Agent driver protocol](edge-driver-protocol.md) | The MQTT protocol between the Edge Agent and its drivers, for anyone writing a driver. |
| [Edge Scout reference](edge-scout.md) | The message formats, names and permissions Edge Scout uses to list a device's addresses. |
| [Derived metrics rule reference](derived-metrics.md) | The rules that calculate a metric from other values of a device: kinds, inputs, triggers, groups, formulas, nulls and limits. |
| [Change-notify API (notify v2)](notify-v2.md) | The WebSocket change-notification API that Factory+ services offer. |

## Terms

| Page | What it covers |
|---|---|
| [Glossary](glossary.md) | The terms used across ACS and the Admin, in alphabetical order. |

## Where to go next

- [Install ACS](../getting-started/install-acs.md) if you do not have an install yet.
- [Documentation home](../README.md) for the full list of guides and concepts.
