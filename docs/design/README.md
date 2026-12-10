# Design records

Each design record in this folder describes a decision as it stood when the record was written, and the records are not kept up to date, so the code and the user documentation win wherever they disagree with a record.

The records are for contributors who want to know why part of ACS was built the way it was. If you want to install, run or use ACS, start from the [documentation](../README.md) instead. Each record opens with a note that gives its status, and the table below gives the same status with a link to the page that covers the feature today.

| Date | Record | Status | Covered today by |
|---|---|---|---|
| 2026-12-10 | [Preferred source for a metric](2026-12-10-preferred-source-design.md) | Approved, not built | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md), for how a metric is read today |
| 2026-12-01 | [Multiple connections per device](2026-12-01-multiple-connections-design.md) | Approved, not built | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md), for how a device is read today |
| 2026-12-01 | [Derived metrics](2026-12-01-derived-metrics-design.md) | Approved, not built | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md), for how a metric is read today |
| 2026-11-24 | [Edge Scout](edge-scout.md) | Built in PR [#968](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/968) and [#970](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/970) | [Scan a device for addresses](../guides/edge/scan-device-addresses.md), [Edge Scout reference](../reference/edge-scout.md) |
| 2026-11-10 | [Create users directly in the KDC](2026-11-10-create-user-direct-kdc.md) | Built in PR [#898](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/898) | [Manage users and permissions](../guides/access/manage-users-and-permissions.md), [`acs-user-admin`](../../acs-user-admin/README.md) |
| 2026-11-09 | [Create users through the Kerberos keys operator](2026-11-09-create-user-via-operator.md) | Not built, the direct-to-KDC design was built instead | [Manage users and permissions](../guides/access/manage-users-and-permissions.md) |
| 2026-08-11 | [Pathfindr asset tracking driver](2026-08-11-pathfindr-driver.md) | Built in PR [#714](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/714) | [`edge-pathfindr`](../../edge-pathfindr/README.md) |
| 2026-08-11 | [Custom driver UIs](2026-08-11-custom-driver-uis.md) | Built in PR [#714](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/714) | [Driver-supplied configuration UIs](../development/driver-custom-ui.md) |
| 2026-08-05 | [ISA-95 tree viewer](2026-08-05-isa95-tree-viewer.md) | Built differently in PR [#967](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/967), as an editable tree | [ISA-95 placement](../services/isa95-placement.md) |
| 2026-07-30 | [Schema editor](2026-07-30-schema-editor.md) | Built in PR [#702](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/702) | [Schema editor](../services/schema-editor.md) |
| 2026-07-27 | [Move an edge deployment to another host](2026-07-27-move-edge-deployment.md) | Built in PR [#695](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/695) | [Manage edge deployments](../guides/edge/manage-edge-deployments.md) |
| 2026-07-27 | [Cross-realm Kerberos login for Keycloak](2026-07-27-keycloak-cross-realm.md) | Built in PR [#698](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/698) | [Let users from another Kerberos realm sign in](../guides/access/cross-realm-sign-in.md) |
| 2026-05-14 | [i3X incremental object tree refresh](2026-05-14-i3x-incremental-object-tree-refresh.md) | Built in PR [#625](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/625), replaced in PR [#797](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/797) | [`acs-i3x/docs/design.md`](../../acs-i3x/docs/design.md) |
| 2026-05-07 | [Factory+ as Keycloak's user store](2026-05-07-keycloak-user-storage-spi.md) | Built in PR [#646](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/646), with the `fp_permissions` claim in place of `fp_groups` | [Access control](../concepts/access-control.md), [`acs-keycloak-spi`](../../acs-keycloak-spi/README.md) |
| 2026-04-08 | [Device UUID alignment](2026-04-08-device-uuid-alignment.md) | Built in PR [#627](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/627) | [Data and the UNS](../concepts/data-and-the-uns.md) |
| 2026-04-01 | [i3X service pitch](2026-04-01-acs-i3x-pitch.md) | Built in PR [#625](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/625), changed a lot since | [i3X](../services/i3x.md) |
| 2026-04-01 | [i3X service implementation plan](2026-04-01-acs-i3x.md) | Built in PR [#625](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/pull/625), changed a lot since | [i3X](../services/i3x.md) |
| 2026-04-01 | [i3X specification proposals](2026-04-01-acs-i3x-spec-proposals.md) | Not built | [i3X](../services/i3x.md) |
| 2024-10-10 | [Dynamic deployment proposal](dyn-deploy/README.md), ACS v3 | Not built | [Edge clusters](../concepts/edge-clusters.md), [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| 2024-10-02 | [Reconciliation service](dyn-deploy/reconciliation.md), ACS v3 | Not built | [Edge Agent and drivers](../concepts/edge-agent-and-drivers.md) |
| 2024-06-03 | [Rendezvous service](dyn-deploy/rendezvous.md), ACS v3 | Not built | Nothing, ACS has no equivalent |
| 2024-06-03 | [Change-notify API notify/v1](dyn-deploy/notify-v1.md), ACS v3 | Replaced by notify/v2 | [notify/v2 reference](../reference/notify-v2.md) |
| 2024-06-06 | [Auth service redesign](dyn-deploy/auth/overview.md), ACS v3 | Built differently in the v4 releases | [Access control](../concepts/access-control.md) |
| 2024-06-13 | [Minimal Auth proposal](dyn-deploy/auth/minimal.md), ACS v3 | Built in the v4 releases, without JSON grant targets | [Access control](../concepts/access-control.md) |
| 2024-06-06 | [S-expression permission templates](dyn-deploy/auth/sexpr.md), ACS v3 | Not built | [Access control](../concepts/access-control.md) |

The statuses mean:

- **Built** means the feature shipped largely as the record describes it, and the note at the top of the record names any difference that matters.
- **Built differently** means the feature shipped in a different shape from the one the record describes.
- **Replaced** means another design was built and is used in its place.
- **Approved, not built** means the design is agreed and the build has not finished.
- **Not built** means the design itself was never built. The status says when another design was built instead.

## Where to go next

- [ACS documentation](../README.md), for how ACS works and how to run it
- [Develop ACS](../development/README.md), for how to set up a development environment and contribute
