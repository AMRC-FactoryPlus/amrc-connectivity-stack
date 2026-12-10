# Derived metrics rule library

This library is the rule engine for derived metrics in the Edge Agent. It parses and checks rules, compiles formulas, runs the eight kinds of rule with their triggers and groups, keeps their state across a reload, and replays recorded events against a simulated clock. The design is in [`docs/design/2026-12-01-derived-metrics-design.md`](../../docs/design/2026-12-01-derived-metrics-design.md), and the reference for people who write rules is [`docs/reference/derived-metrics.md`](../../docs/reference/derived-metrics.md).

## Build and test

The library is TypeScript and uses nothing specific to Node. It has three consumers, and each loads it differently.

| Consumer | How it loads the library |
|---|---|
| The Edge Agent's Jest tests | `acs-edge/jest.config.ts` maps the package to `lib/index.ts` at run time, and `acs-edge/tsconfig.test.json` does the same for type checks, so ts-jest compiles the source with the agent's and never a stale installed copy |
| The Edge Agent image | `acs-edge/Dockerfile` runs `npm run build`, which writes the ES module build to `dist`, before the agent installs its dependencies |
| The Admin UI | `acs-admin/vite.config.js` and `acs-admin/vitest.config.js` alias the package to `lib/index.ts` |

The Edge Agent's tests type-check the source with their own settings, which are TypeScript 4.9, `lib` set to ES2020 and `strict` off. The source must compile there as well as under its own strict settings, so it uses no later library functions such as `replaceAll` or `Object.hasOwn`, and it narrows a result by `ok === false` rather than `!ok`, which needs strict null checks.

Run the tests and the benchmark with Node 22 or later:

```sh
npm install
npm test
npm run bench
```

The tests use `node:test` and never wait on real time. Every test that depends on time runs the engine on `SimClock` and moves the clock itself.

## Using the library

All times that cross the library's boundary are nanoseconds as a `bigint`. The engine takes its clock and its timers as arguments.

| Function | Use |
|---|---|
| `compile_rule(rule, context)` | Checks one rule. Returns `{ ok: true, rule, warnings }` or `{ ok: false, problems, warnings }`. `context` gives the metric's declared type, and the type, static value and source of each input |
| `validate_device(device)` | Checks every rule of a device together and returns `{ problems, warnings }`. A problem stops a save and a warning does not |
| `engine_options(device)` | The rules and sources to build an `Engine` with, from the same description of a device |
| `rule_revision(rule, connections)` | The 12-digit revision of a rule and the connection each input is read through |
| `new Engine({ rules, sources, clock, timers, log, on_results, debug, name, gather, offset, paused })` | The engine for one device. Results from timers arrive through `on_results`. `offset` is the device's Interval offset, which `interval_offset(name)` gives |
| `engine.sample(input, value, ts, arrival, flags)` | One sample. `input` is the metric name, or the id `input_id` gives a direct read |
| `engine.invalid(input, reason, arrival)` | A failed reading, or `CONNECTION_DOWN` for an input whose connection is down |
| `engine.end_batch()` | Runs the units that are due and returns the results |
| `engine.pause()`, `engine.resume()` | The device dies and is born. `resume` returns the results for the birth |
| `engine.snapshot()`, `engine.restore(state)` | Values and state across a config reload |
| `engine.stop()` | Cancels every timer |
| `engine.stateful(metric)`, `engine.birth_value(metric)` | Whether a metric's rule keeps history, and the value its birth carries: the last value published, or null when an input is missing, invalid or stale |
| `engine.input_status(input)` | `ok`, `missing` or `invalid` for an input the engine knows |
| `replay(rules, events, options)` | Runs JSON lines in the format of section 14 of the design against `SimClock` and returns every result |

`npm run replay -- <setup.json> <events.jsonl> [--expected <expected.jsonl>]` runs a sequence offline and prints each result as a JSON line. With `--expected` it compares the results with the file, prints each difference and exits 1 if there is one.

The engine's `debug` lines are in the replay format, so a log taken from a device can be replayed as it is. The named replay cases are in `test/replay/`, one directory each, with the rules and sources in `setup.json`, the events in `events.jsonl` and the expected results in `expected.jsonl`. The expected results were worked out from the design, not copied from the engine.

## Benchmark

`npm run bench` measures the targets of section 12 of the design. These figures are from Node 22.24.0 in Docker on an Apple silicon Mac (linux arm64), on 10 December 2026.

| Case | Target | Measured |
|---|---|---|
| One sample for one metric input | under 1 µs | 0.11 µs |
| One `Scale` calculation, with its sample | under 2 µs | 0.24 µs |
| One six-input formula, with its sample | under 5 µs | 0.36 µs |
| 1000 samples a second on each of six joints, a group of six under `Change` with `Wait` | none | 1.61 ms for each second of data, 0.16% of one core |
| 1000 devices of ten `Interval` rules each, on one 1 s interval | none | 8.53 ms for one tick of every device, 8.53 µs a device |
| Two connections at 100 ms and 5 s, under `All` and under `Change` with `Wait` | none | 584 µs for each minute of data |

Figures vary by about 30% from run to run. The section 12 targets are measured again with the Edge Agent's own benchmark once the engine is part of the read path, because there the cost includes the decode and the publish.

## Decisions

The design leaves these points open. Each was decided within its intent.

### Rules and formulas

- The 12 kB limit on a rule is 12 × 1024 bytes of its UTF-8 JSON text.
- `round` rounds halves away from zero, so `round(-2.5)` is -3. A `Scale` with `Round` does the same.
- `pi` and `e` can't be input names, because a formula could not tell them from the constants.
- `min` and `max` take two or more arguments. `bits` takes a count from 1 to 32, and its start plus count must stay within 64 bits.
- The formula functions `bit` and `bits` read a number as 64-bit two's complement. The `Bit` kind and `Map` with `Bit` read it at the width of the input's declared type, so bit 15 of an `Int16` of -1 is set and bit 20 is not.
- Besides the three warnings of section 13.1, the checks warn about a `Stale_After` that has no effect because no input is on a polled connection, a `Scale` into an integer type with a fraction and no `Round`, a formula input the formula does not use, and a rule whose inputs are all static.

### Triggers

- An invalid reading under `Change` runs the unit at once, and ends any `Wait` in progress, so the null is not held back.
- Inside one batch an `All` unit runs only on a full set of fresh samples. An input that is stale or invalid is not waited for, but that is decided at the end of the batch, so a stale input that returns in the same batch as the others completes the set.
- A result of an `All` unit that ran because an input went stale carries the time the staleness was found.
- A polled input that has had no sample becomes stale `Stale_After` after the engine starts or resumes.
- The time the engine spends paused does not count towards `Stale_After`. An input's time without a sample is measured again from the resume, and the time before the pause still counts.
- A group whose members have more than one input between them and no `Trigger` publishes null for every member. A member whose `Trigger` or `Stale_After` differs from the first member in name order publishes null, and the others run.
- The engine uses one timer, for the earliest of its waits, ticks, windows and stale checks.

### Results and nulls

- An engine that starts running behaves as if a birth with every metric null had just been published, so a null before a metric's first value is not sent. The Edge Agent starts its engines paused, and the birth carries those nulls.
- A birth result carries the newest timestamp of its inputs, or the birth time when an input has no good value.
- A window that had no value at its start gives null, whatever its function, so a window result always covers the whole period. That null is sent only when the window before it had a value.
- A sample whose arrival falls before the current window's start counts in the current window.
- A window that overlaps a pause, the engine's start or a reload gives null.
- `Count` takes the first sample after a reload or a resume as its baseline, so a change during the gap is not counted. `Time_Between` and `Time_In_State` keep their start across a reload, and drop it when the device dies.

### The engine and replay

- The engine runs from its creation unless `paused` is set.
- `engine.published()` returns the last value published for each metric, which the Edge Agent can use to fill a birth that follows a reload.
- `replay` names an input by its engine id or by the name the rule gives it, so a direct read can be replayed by its input name.
- A `reload` line in a replay takes a snapshot, stops the engine and restores the snapshot into a new paused engine, as the Edge Agent does. The device is born again on a `resume` line.
- An `up` line in a replay does nothing. A connection's inputs are valid again from their first good sample, which the next lines give.
