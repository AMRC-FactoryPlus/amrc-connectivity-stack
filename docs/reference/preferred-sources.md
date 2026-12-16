# Preferred source reference

A preferred source is a second source for a read metric. The Edge
Agent takes the metric's value from it while it publishes, and from the
metric's ordinary address at all other times. It suits equipment that
has a slow source that always publishes, such as a controller, and a
fast source that publishes only during a capture, such as a
high-speed stream. Consumers see one metric, so the schema, the
historian, the UNS and i3X need no change.

This page lists the keys, metrics, checks and settings. The
[preferred source design](../design/2026-12-10-preferred-source-design.md)
gives the reasons behind each point, and
[Connect a device](../guides/edge/connect-a-device.md#give-a-metric-a-preferred-source)
shows how to set one up in the Admin UI.

## Where a preferred source is stored

A preferred source is three keys on a metric of the device's origin
map, beside its `Address` and `Path`.

| Key | Value |
|---|---|
| `Preferred_Connection` | The UUID of the connection. It must be one of the device's connections |
| `Preferred_Address` | The address, in the form that connection's driver takes |
| `Preferred_Path` | The path, if that driver takes paths |

Other keys of Device Information and the connection:

| Key | Where | Value |
|---|---|---|
| `preferredPaused` | Device Information | The connections whose preferred sources are paused. Absent when none is paused |
| `preferredTimeout` | Connection configuration | How long, in ms, a preferred source on this connection stays in use after its last reading. A whole number from 100 to 60000. Absent means 1000 |

The Edge Agent config carries the same values as `preferredConnection`,
`preferredAddress` and `preferredPath` on each tag, `preferredPaused`
on the device and `preferredTimeout` on the connection. An Edge Agent
from an earlier release ignores them and reads every metric from its
ordinary address.

## Which source is in use

- Each metric starts on its ordinary source.
- The first preferred reading that is in step with the clock moves the
  metric to the preferred source at once.
- The metric returns to its ordinary source when no preferred reading
  has arrived for the connection's preferred timeout, or at once when
  the preferred connection leaves `UP`.
- Ordinary readings that arrive while the preferred source is in use
  are kept. At the return the Edge Agent publishes them at their own
  times, so the stored series has no gap. A later preferred reading
  discards them.
- Metrics fed by the same driver messages change source together.
- A reading is in step when its payload timestamp is within 2000 ms of
  the Edge Agent's clock when it arrives. The Edge Agent ignores a
  preferred reading that is out of step, and uses no preferred source
  for a metric while its ordinary reading is out of step. Set
  `PREFERRED_STEP_LIMIT_MS` on the Edge Agent to change the limit.
- A preferred reading that is not later than the last value published
  is not published, but still keeps the preferred source in use. An
  ordinary reading is never dropped for its time. It is moved to one
  nanosecond after the last value published.
- A write goes to the ordinary address through the ordinary
  connection. The value it stores counts as an ordinary reading.

## Metrics the Edge Agent publishes

For each connection a device uses for preferred sources, where
`<id>` is the connection's driver id:

| Metric | Type | Value |
|---|---|---|
| `Preferred_Source/<id>/In_Use` | Boolean | True while any of the device's metrics takes its value from the connection. True carries the time of the first preferred reading, and false the time of the last preferred reading plus one nanosecond |
| `Preferred_Source/<id>/Fault` | String | One of the faults below |
| `Alerts/Preferred_Source/<id>/...` | Alert | Active while `Fault` is not `None`. The alert type is "Edge Agent: Preferred source fault" |

| Fault | Meaning |
|---|---|
| `None` | No fault |
| `Driver` | A connection used only for preferred sources reports `CONF`, `AUTH` or `ADDR` |
| `Clock` | Readings are being ignored as out of step |
| `Disagreement` | Five ordinary readings in a row fell outside the preferred values seen around them, widened by 5 percent of `Eng_High` minus `Eng_Low`. A Boolean disagrees when the stream did not show that state. Five agreeing readings clear it |
| `Timeout` | The metric returned to its ordinary source more than 10 times in 60 seconds |

A metric's birth carries the properties `preferredConnection`,
`preferredAddress` and `preferredPath`. The node publishes
`Preferred_Sources` with the value 1 when its Edge Agent supports
preferred sources.

A connection used only for preferred sources takes no part in deciding
whether the device is alive, gets no connection alert and cannot be
required.

## Checks on save

These refuse the save and name the metric:

- A preferred source needs an address or path of its own on the same
  metric, and no rule and no static value.
- `Preferred_Connection` is one of the device's connections.
- The two sources differ in connection, address or path.
- `preferredPaused` holds only the device's connections.
- A connection used only for preferred sources is not required.
- No metric has a name under `Preferred_Source/`.

These warn and save anyway:

- The node's Edge Agent does not publish `Preferred_Sources`.
- The preferred timeout is shorter than the poll interval of the
  ordinary connection.
- A rule that takes the metric has a `Stale_After` no longer than the
  timeout plus the ordinary poll interval. A rule gets no sample of
  the metric while the Edge Agent waits to return.
- The preferred connection has a binary payload format, so its bytes
  are read with the metric's own type and byte order.

## Derived metrics

A metric with a preferred source stays a read metric, so a rule can
take it. The rule receives the values of the source in use. Adding,
changing or removing a preferred source on an input changes the rule's
revision.

## Upgrade

Service setup puts the three keys back on any Edge Agent config tag
that was saved without them from an Admin UI page loaded before the
upgrade, while the device's origin map still has them.
