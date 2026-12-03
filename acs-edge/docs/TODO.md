# Open design notes on the Edge Agent's connection code

The Edge Agent talks to its drivers through the code in `lib/device.ts` and `lib/devices/driver.ts`, which has these open items.

- [ ] `DeviceConnection.readMetrics` accepts payload format and
  delimiter arguments. `DriverConnection`, the only connection type
  the agent runs, ignores them. Payload parsing belongs on the Edge
  Agent side, so the arguments should go.

- [ ] `writeMetrics` also accepts format and delimiter, and
  `DriverConnection` ignores them too. Ideally every device write
  would accept a plain Buffer, as a read might provide.

- [ ] More generally, the connections shouldn't see the metrics at
  all, and should operate entirely on addresses. `readMetrics` and
  `writeMetrics` still take a `Metrics` object.
