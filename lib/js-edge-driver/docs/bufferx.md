# Buffer conversion functions

`BufferX` is a set of functions that turn a number or a JSON value into a `Buffer` and back. A JavaScript driver uses them because its handler returns each value to the Edge Agent as a `Buffer`.

```js
import { BufferX } from "@amrc-factoryplus/edge-driver";

const buf = BufferX.fromDoubleLE(24.5);
const val = BufferX.toDoubleLE(buf);
```

In the lists below, `%e` stands for either `BE` or `LE`, for big-endian or little-endian byte order, so `fromInt16%e` means `fromInt16BE` and `fromInt16LE`. Each function uses the `Buffer` method of the same type (`writeInt16BE`, `readInt16BE` and so on), and the Node.js documentation for that method gives the full details.

To build a `Buffer` from a value:

```text
fromBigInt64%e
fromBigUInt64%e
fromInt32%e
fromUInt32%e
fromInt16%e
fromUInt16%e
fromInt8
fromUInt8
fromDouble%e
fromFloat%e
fromJSON
```

To read a value from the start of a `Buffer`:

```text
toBigInt64%e
toBigUInt64%e
toInt32%e
toUInt32%e
toInt16%e
toUInt16%e
toInt8
toUInt8
toDouble%e
toFloat%e
toJSON
```

`fromJSON` writes the value as JSON text, and `toJSON` parses it back. The Edge Agent decodes each `Buffer` with the payload format and metric types set on the device in the Admin, so the bytes your driver sends must match that configuration (for example a `FloatBE` metric needs `fromFloatBE`). [Data packet formats](../../../docs/reference/edge-driver-protocol.md#data-packet-formats) in the driver protocol describes the formats.
