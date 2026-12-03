# i3X service: known deviations and limits

This page lists where the `acs-i3x` service differs from the i3X 1.0 specification, and the limits in its current behaviour that are worth fixing. It is for contributors who work on the service, and for anyone who needs to know whether a client written for i3X 1.0 will work against ACS. The [technical design](design.md) explains how the service works.

Each entry has an ID, which the design page uses to refer to it. The specification is the `1.0` branch of [github.com/cesmii/i3X](https://github.com/cesmii/i3X).

## Deviations from the specification

| ID | Area | What ACS does | What i3X 1.0 asks for | Status |
|---|---|---|---|---|
| D1 | Sign-in | ACS accepts Kerberos (`Negotiate`, or `Basic` with a principal name and password), opaque bearer tokens from `POST /token`, and Keycloak access tokens. It has no API keys | The RFC says implementations must support API keys as a minimum, and may replace them with JWT or OAuth. Whether Keycloak tokens count as that replacement is not settled | Open |
| D9 | Values | A value read of a composition at `maxDepth` 1 includes its direct leaves | `maxDepth` 1 is the element itself only, which for a composition is no value, as subscriptions already do | Open |

## Limits to improve

| ID | Area | Current behaviour | Better behaviour | Notes | Status |
|---|---|---|---|---|---|
| L2 | Object types without schemas | A `Schema_UUID` that devices use but that has no entry in the ConfigDB Schema app is listed as an object type with an empty schema, `{}` | Require a schema, or build one from the Sparkplug birth certificate | Most devices have schemas, so this is rare | Open |
| L3 | SSE scope | Subscriptions only send values from devices that publish to the UNS, which needs an ISA-95 placement and the UNS ingester | Send values from every device, including those only on Sparkplug | It could subscribe to `spBv1.0/#` directly, or use the Sparkplug historian's data. Both need design work, because Sparkplug uses protobuf and metric aliases, which need birth certificates to be tracked | Open |
| L4 | Device identity | A device's elementId is its ConfigDB UUID, while the objects inside it use their `Instance_UUID` | Use `Instance_UUID` throughout, or offer a way to map one to the other | Changing it would change every device's elementId, which breaks clients that stored them | Open |
| L7 | Leaves with no InfluxDB data | A leaf read on its own, with no UNS value and no point in InfluxDB in the last 30 days, is queried again on every read | Remember "no data" for a while, as a composition read whole already does | Only matters for clients that poll many leaves that are never written | Open |
| L8 | `Address` compositions | The tree builder skips every origin map key named `Address`, because `METADATA_KEYS` treats it as metadata, so a composition with that name only appears when UNS data arrives for it | Tell metadata from containers by their shape, not their name | | Open |
