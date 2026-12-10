# Derived metrics rule reference

A derived metric is a metric whose value the Edge Agent calculates from
other values of the same device, by a rule, instead of reading it from
an address. This page lists everything a rule can say. The
[derived metrics design](../design/2026-12-01-derived-metrics-design.md)
gives the reasons behind each point, and the rule library in
[`lib/js-derived-metrics`](../../lib/js-derived-metrics/README.md)
implements it.

The rule library is built and tested. The Edge Agent does not run
rules yet, and the Admin UI does not offer a form for them yet, so a
rule written today has no effect.

## Where a rule goes

A rule is held in a `Derived` key on a metric of a device's origin map,
as a JSON string. The metric's other keys, such as `Sparkplug_Type`,
`Eng_Unit` and `Record_To_Historian`, keep their meaning. A metric with
`Derived` has no `Address`, `Path`, `Value` or `Connection` of its own.

The examples on this page show the rule as an object so that it is
easier to read.

```json
{
    "Kind": "Formula",
    "Inputs": {
        "power":   { "Metric": "Status/Power_On" },
        "spindle": { "Metric": "Spindles/1/Is_Rotating" },
        "alarm":   { "Metric": "Status/Alarm_Active" }
    },
    "Formula": "power and spindle and not alarm",
    "Trigger": { "On": "Change", "Wait": 20 }
}
```

## The keys of a rule

| Key | Required | Meaning |
|---|---|---|
| `Kind` | yes | One of the eight kinds below |
| `Inputs` | yes | A map from input name to input, at most 32 |
| the kind's parameters | per kind | See [Kinds](#kinds) |
| `Trigger` | when the rule, or its group, has more than one input | When the rule is calculated. See [Triggers](#triggers) |
| `Stale_After` | with the `All` trigger | Milliseconds, 100 or more. See [Nulls](#nulls) |
| `Group` | no | The name of the group the metric belongs to, at most 64 characters. See [Groups](#groups) |

A key that the rule's kind does not define is a problem, and the rule
is refused.

## Inputs

An input name is a letter followed by letters, digits and underscores,
at most 32 characters. It can't be `and`, `or`, `not`, `true` or
`false` in any letter case, or the constants `pi` and `e`.

| Form | Keys | Meaning |
|---|---|---|
| Metric | `Metric` | Another metric of the same device, by its path in the origin map joined with `/`. It must be a read or static metric, not a derived one, and not one of the Edge Agent's `Device Control/` or `Alerts/Connection/` metrics |
| Direct read | `Address`, `Type`, and optionally `Path` and `Connection` | A device address, read and decoded the way a read metric is, and not published. `Type` is a Sparkplug type with its byte order, such as `UInt16LE`. `Connection` is the UUID of one of the device's connections, and without it the direct read uses the device's first connection |

An input can be Boolean, any integer type, Float, Double, String,
Text, UUID or DateTime. A static metric used as an input is a constant
that never causes a calculation and is never stale.

## Kinds

| Kind | Inputs | Parameters | Result |
|---|---|---|---|
| `Scale` | 1 number | `Scale` (default 1), `Offset` (default 0), `Round` (default false) | `x * Scale + Offset`, rounded to the nearest whole number when `Round` is true |
| `Bit` | 1 integer | `Bit` (0 to 63), `Count` (1 to 32, default 1) | A Boolean for one bit, or the unsigned value of `Count` bits starting at `Bit` |
| `Map` | 1 integer, Boolean or string | `Map`, a list of `{ "From": ..., "To": ... }`, and optionally `Default`, `Bit` and `Count` | The `To` of the entry whose `From` equals the input, after taking the bits when `Bit` is given. With no match, `Default`, or null when there is none |
| `Formula` | 1 to 32 | `Formula` | The value of the formula. See [Formulas](#formulas) |
| `Window` | 1, or a formula in `Of` | `Function`, `Period` (ms, 100 or more), `Of` (optional) | One result for each window |
| `Count` | 1 Boolean, or a formula in `Of` | `Of` (optional) | The number of times the condition has gone from false to true |
| `Time_Between` | 1 Boolean, or a formula in `Of` | `Of` (optional) | The seconds between the last two false-to-true changes |
| `Time_In_State` | 1 Boolean, or a formula in `Of` | `Of` (optional) | The seconds the condition stayed true, published when it goes false |

`Bit` and `Map` with `Bit` read a negative number in its two's
complement form at the width of the input's declared type. A `To`
value can't be an empty string.

### Windows

Windows follow each other with no overlap and are aligned to the Unix
epoch on the Edge Agent's clock, so a 10 s window always ends on a
multiple of 10 s. The result carries the end of the window as its
timestamp. A sample belongs to the window in which the Edge Agent
received it, and a value holds until the next sample.

| `Function` | Result |
|---|---|
| `Mean` | The time-weighted mean |
| `Min`, `Max` | The lowest and highest value held during the window |
| `Samples` | The number of samples received in the window |
| `Sum` | The sum of the samples received in the window |
| `Rate` | The value at the end minus the value at the start, divided by the period in seconds |
| `Time_True` | The seconds a Boolean was true during the window |
| `Edges` | The number of false-to-true changes in the window |

A window is null when its input had no value at the start of the
window, or was missing, stale or invalid at any time in it, or when the
device was dead or the Edge Agent reloaded during it.

### Count, Time_Between and Time_In_State

| Point | `Count` | `Time_Between` | `Time_In_State` |
|---|---|---|---|
| Value at start | 0, once the input has its first sample | null until two changes to true have been seen | null until one complete stay has been seen |
| A first sample that is already true | not counted | not a start | not a start |
| Input invalid, stale or device dead | null, and on recovery the count again. The first sample after recovery is not counted as a change | the next result needs two new changes | a stay in progress is abandoned |
| Timestamp of a result | the sample that completed the change | the same | the same |

A part count and a cycle time come from one cycle-complete bit with
two rules on the same input, a `Count` and a `Time_Between`.

## Formulas

A formula is one expression over the rule's input names. Formulas are
used by the `Formula` kind and in `Of`.

| Part | Form |
|---|---|
| Numbers | Decimal (`12`, `0.5`, `1e-3`) or hexadecimal (`0x1F`) |
| Strings | In single or double quotes, with `\\`, `\'` and `\"` as escapes |
| Words | `and`, `or`, `not`, `true`, `false`, in any letter case |
| Constants | `pi`, `e` |
| Arithmetic | `+`, `-`, `*`, `/`, `%` |
| Comparison | `==`, `!=`, `<`, `<=`, `>`, `>=` |
| Arithmetic functions | `abs`, `min`, `max`, `round`, `floor`, `ceil`, `trunc`, `sqrt`, `pow`, `exp`, `ln`, `log10`, `clamp(x, low, high)` |
| Trigonometry | `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2` |
| Bits | `bit(x, n)`, `bits(x, start, count)` |
| Choice | `if(condition, a, b)` |

The operators `^`, `&`, `|`, `&&`, `||`, `!` and `=` are refused, with
a message that names the word or function to use instead.

- Values are numbers, Booleans or strings, and nothing is converted
  for you. Arithmetic needs numbers, `and`, `or` and `not` need
  Booleans, and a comparison needs two values of the same type.
  Strings can only be compared with `==` and `!=`.
- `%` gives a result with the sign of the divisor, so `-190 % 360` is
  170.
- `round` rounds halves away from zero. `min` and `max` take two or
  more arguments.
- A step that gives a number that is not finite, such as a division by
  zero, gives null, and a null passes through every operator and
  function to the result.
- `if`, `and` and `or` evaluate only what they need, so
  `if(d == 0, 0, n / d)` is safe.
- A 64-bit integer input is a number in arithmetic when it lies within
  plus or minus 2^53. `bit` and `bits` work on the whole 64-bit value.
- A formula is at most 1,024 characters, 256 parts and 32 levels deep.

## Triggers

The trigger says when a rule, or a whole group, is calculated. An
input is fresh when it has had a sample since the rule last ran. A
rule with one input runs on every sample and needs no trigger.

| Trigger | The rule runs |
|---|---|
| `{ "On": "Change" }` | at the end of each batch of readings that brought a sample for any input |
| `{ "On": "Change", "From": [names] }` | as above, but only samples of the named inputs cause a run |
| `{ "On": "Change", "Wait": ms }` | once every input is fresh, or when the wait ends, whichever comes first. `Wait` is 1 to 10,000 ms |
| `{ "On": "Change", "From": [names], "Wait": ms }` | as the row above, but only a sample of a named input starts the wait |
| `{ "On": "All" }` | when every input is fresh |
| `{ "On": "All", "Within": ms }` | when every input is fresh and the samples were taken within `Within` ms of each other. `Within` is 1 to 60,000 ms |
| `{ "On": "Interval", "Every": ms }` | every `Every` ms, 100 or more, on the Edge Agent's clock, with the latest value of every input |

Choose the trigger by how the sources report.

| Sources | Trigger |
|---|---|
| A polled driver, or a device that publishes on a fixed cycle | `All`, with `Stale_After` longer than the slowest poll |
| A source that reports only on change, such as an OPC UA subscription | `Change` with `Wait` |
| Inputs read through two connections | `Change` with `Wait`, or `All` when both are polled |
| A value to take at the moment a strobe arrives | `Change` with `From`, and a `Wait` when the strobe and the value come through different connections |
| A regular series whatever the inputs do | `Interval` |

Plain `Change` can publish a result from a half-updated set when
related values arrive in two batches, and it always does for inputs on
two connections. The checks warn about it.

## Groups

Derived metrics on one device with the same `Group` form a group. A
group has one trigger over all its members' inputs. Every member is
calculated from the same input values, and all are published together
with one timestamp whenever any of them changes.

- Only `Scale`, `Bit`, `Map` and `Formula` rules can join a group.
- Every member must have the same `Trigger` and `Stale_After`. A
  member that differs from the first member in name order is null.
- A member whose rule has a problem, or whose inputs are invalid, is
  null in every set, and the other members carry their values.
- A `Scale` rule with no `Scale` and no `Offset` publishes a value
  unchanged, which is how a value that needs no conversion joins a
  group.

## Results

| The result of | Carries the timestamp of |
|---|---|
| A `Change` or `All` run | the newest sample that caused the run |
| An `Interval` run | the tick |
| A `Window` | the end of the window |
| `Count`, `Time_Between`, `Time_In_State` | the sample that completed the change |
| A null from a failed reading | the arrival of that reading |
| A null from a stale input | the moment the input was found stale |
| A null from a connection going down | the moment the connection was seen to be down |

A result is checked against the metric's `Sparkplug_Type` before it is
published, and a result that does not fit is null.

| Type | Accepted result |
|---|---|
| Float, Double | a finite number the type can hold |
| Integers up to 32 bits | a whole number inside the type's range |
| 64-bit integers | a whole number within plus or minus 2^53 |
| Boolean | a Boolean |
| String, Text | a string that is not empty |
| DateTime | a whole number of milliseconds |

A derived metric can't have any other type. A fraction is never put
into an integer type, so round it with `Round` on a `Scale` rule or
with `round`, `floor`, `ceil` or `trunc` in a formula.

`Scale`, `Bit`, `Map`, `Formula` and `Count` publish only when their
value changes. `Interval`, `Window`, `Time_Between` and `Time_In_State`
results are facts about a period or an event, so they are always
published, even when equal to the last one.

## Nulls

A rule gives null when one of its inputs is:

- **missing**, because it has had no sample since the device started
- **invalid**, because its last reading failed or its connection is
  down
- **stale**, because it is read through a polled connection and has
  had no sample for longer than the rule's `Stale_After`

and also when the calculation gives null or the result does not fit
the metric's type. A null is published once, and nothing more is sent
for the metric until it has a value again. In a group, a null member
is published with every set. The Edge Agent logs the reason for each
null once.

`Stale_After` applies only to inputs on polled connections, because an
input that reports only on change is healthy when it is quiet. An
`All` rule must have a `Stale_After`, so that it does not wait for ever
for a polled input that has stopped.

## Limits

| Limit | Value |
|---|---|
| Inputs per rule | 32 |
| Derived metrics per device | 500 |
| A rule as stored | 12 kB |
| Formula | 1,024 characters, 256 parts, 32 levels deep |
| `Map` | 256 entries, each `To` at most 128 characters |
| Input name, group name | 32 and 64 characters |
| `Address` and `Path` of a direct read | 512 characters each |
| `Wait` | 1 to 10,000 ms |
| `Within` | 1 to 60,000 ms |
| `Every`, `Period`, `Stale_After` | 100 ms or more |

## Problems and warnings

A rule is checked on its own and with the other rules of its device. A
problem stops the device from being saved, and a warning does not.

| Problems | Warnings |
|---|---|
| A key, kind, input, trigger or value that breaks the rules on this page | Plain `Change` over inputs on two connections |
| An input metric that does not exist, is derived, or is one of the Edge Agent's own | `All` over an input that is not on a polled connection |
| An input type that does not suit the kind, or a formula with a type error | A `Stale_After` shorter than the slowest poll among the inputs |
| A direct read on a connection the device does not have | A `Stale_After` with no input on a polled connection |
| Members of a group that disagree, or a group with more than one input and no trigger | A formula input the formula does not use, or a rule whose inputs are all static |
| More than 500 derived metrics on the device | A `Scale` with a fraction into an integer type and no `Round` |
