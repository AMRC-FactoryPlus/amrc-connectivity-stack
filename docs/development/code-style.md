# Code style

This page sets out how JavaScript, TypeScript and Elixir code in ACS is written. It is for anyone who changes code in this repository, and reviewers check pull requests against it, because services that look alike are quicker to read, review and fix.

The rules describe the code that already exists. When this page and the code around your change disagree, match the file you are editing and mention the difference in your pull request.

## Reference code

The JavaScript style is the style of the core services and the shared JavaScript libraries:

- `acs-configdb`, `acs-directory`, `acs-files`, `acs-auth` and `acs-cmdesc`
- the `lib/js-*` libraries

Read an existing file in one of these before you add a new one, and copy its shape. The four files that show most of the rules are `acs-configdb/bin/api.js`, `acs-configdb/lib/api-v1.js`, `acs-configdb/lib/auth.js` and `acs-configdb/lib/notify.js`.

For Elixir, `lib/ex-sparkplug` is the reference.

## JavaScript and TypeScript

### Language and modules

- Write ES modules, with `"type": "module"` in `package.json`.
- JavaScript and TypeScript are both fine, so use the language the service already uses. Most core services are plain JavaScript. `acs-edge` and `acs-i3x` are TypeScript.
- Every import uses an explicit `.js` extension, relative imports included (`./foo.js`, not `./foo`). TypeScript source does the same, so the import specifier is still `.js`.
- Shared libraries come in through `file:` dependencies on `lib/js-*`, such as `"@amrc-factoryplus/service-client": "file:../lib/js-service-client"`. [Shared libraries](libraries.md) explains how these install.
- A TypeScript service keeps the same shape as the JavaScript services: the same `bin/` and `lib/` layout, the same naming and the same start-up pattern. Use TypeScript for its types, not as a reason to restructure.

### Formatting

- Indent with 4 spaces, never tabs.
- Use double-quoted strings.
- End statements with semicolons. Do not rely on automatic semicolon insertion.
- Imports are often lined up with extra spaces before `from`, as in `import * as rx         from "rxjs";`. Match the file you are editing, and do not reformat alignment that is already there.
- Function and method declarations often have a space before the parentheses, as in `constructor (opts) {` and `function entry_response (entry) {`. Match the file you are editing.
- An `if` or `for` whose body is one statement may leave out the braces. Do not add braces only to add them.

### Naming

| Kind of name | Style | Examples |
|---|---|---|
| Classes, and exported maps of constants | `PascalCase` | `Class`, `Perm`, `App`, `BootstrapUUIDs` |
| Methods, functions, local variables and properties | `snake_case` | `setup_routes`, `fetch_acl`, `is_root`, `resolve_upn`, `entry_response` |
| Module-level scalar constants | `SCREAMING_SNAKE_CASE` | `GIT_VERSION` |
| File names | `kebab-case.js` | `api-v1.js`, `git-version.js`, `rx-util.js` |

Do not use `camelCase` for methods. This is the most common difference from the house style in new code, so reviewers look for it.

### Service shape

These rules apply to a central service, which is a long-running Node.js process that runs in the ACS cluster. [Writing a central service](writing-a-service.md) walks through a real one.

- `bin/` holds the entry point and `lib/` holds the code. An HTTP service's entry point is `bin/api.js`. There is no `src/` and no compiled `dist/`.
- The entry point follows the pattern in `acs-configdb/bin/api.js`:
  - it creates the Factory+ client at the top level with `await new RxClient({ env, ... }).init()`
  - it creates each collaborator with `new Class({ fplus, ... })`, and awaits `.init()` on those that need it
  - it passes `routes()` to `new WebAPI({ ... }).init()` from `@amrc-factoryplus/service-api`
  - it calls `.run()` on each long-running object at the bottom of the file
- A constructor takes a single `opts` object and copies what it needs from it, as in `this.fplus = opts.fplus`. Do not use positional arguments.
- A class gets its logger from `opts.fplus.debug.bound("module-name")`, or from `opts.debug.bound(...)` when it is passed `debug` instead of `fplus`. Store it as `this.log` and call it with a printf-style format string, as in `this.log("message %s %o", a, b)`.
- Check permissions through `fplus.Auth` with the `fetch_acl` and `check_acl` pattern in `acs-configdb/lib/auth.js`. Do not write your own permission checks.
- In a route handler, report an HTTP error by throwing `APIError` from `@amrc-factoryplus/service-api`, and let `WebAPI` turn it into the response. Do not write your own wrappers for async handlers.
- UUIDs and other protocol constants go in `lib/constants.js`, as exported `PascalCase` objects that group related values.

### Reactive code

- Use `rxjs` for streams and change notification. Import it as `import * as rx from "rxjs"` and use `rx.pipe`, `rx.map` and the other operators from that namespace. `acs-configdb/lib/notify.js` shows the usual shape.
- `@amrc-factoryplus/rx-util` (`lib/js-rx-util`) holds operators that several services share. Use one of these before you write your own.

### File headers

Each source file starts with a short comment that names the component, says what the file is for and gives the copyright:

```js
/*
 * ACS ConfigDB
 * Change-notify WS interface
 * Copyright 2024 University of Sheffield
 */
```

Older files say `Copyright <year> AMRC`, and some say `Copyright (c) University of Sheffield AMRC <year>`. Use the form the rest of the service uses.

### Linting

There is no Prettier configuration and no `.editorconfig`, so the formatting rules above are checked by review. ESLint flat configurations (`eslint.config.mjs`) exist in several services, in `edge-test` and in five of the `lib/js-*` libraries. A component whose `Makefile` sets `eslint=` runs ESLint over those directories before `make build` builds its image, and CI runs ESLint for `edge-test` and `lib/js-edge-driver`. [Testing](testing.md) lists what each CI workflow runs.

### Where the code differs

- `acs-admin` is a Vue application and follows the usual Vue style instead: 2-space indentation, single quotes and no semicolons. Match the surrounding file there.
- Some older services do not follow every rule above. When you change one, match the file you are editing rather than reformatting it, and keep style changes out of pull requests that change behaviour.

## Elixir

The Elixir code is in the libraries `lib/ex-sparkplug` and `lib/ex-service-client`, and in the `acs-ingest` service.

### Language and projects

- Use Elixir 1.20 on Erlang/OTP 29. Each project pins the exact versions in its own `.tool-versions` file (`elixir 1.20.5-otp-29` and `erlang 29.1.2` today).
- Each library is its own Mix project. The directory is `lib/ex-<name>` (kebab-case, like `lib/js-*`), the application is `:snake_case` and the top-level module is `PascalCase`. For example, `lib/ex-sparkplug` is the application `:sparkplug_b` with the module `SparkplugB`. `lib/ex-service-client` is an exception, because its application is `:fplus`.
- Projects depend on each other through path dependencies, such as `{:sparkplug_b, path: "../ex-sparkplug"}`, not through Hex.
- Use the standard Mix layout: code in `lib/`, tests in `test/`, and one module per file, with the path following the module name. `SparkplugB.Topic` is `lib/sparkplug_b/topic.ex`. Elixir file names are `snake_case.ex`, unlike JavaScript's `kebab-case.js`.
- Commit generated code, such as the protox output in `lib/ex-sparkplug`, and never edit it by hand. The project's README says how to generate it again.
- A forked Erlang library sits in `lib/erl-<name>` and is used as `{:<name>, path: "../erl-<name>", manager: :rebar3}`. Each fork has a `FORK.md` that records where it came from and every patch it carries. `lib/erl-kerlberos` is the example.

### Formatting and checks

- Format with `mix format`, using the `.formatter.exs` that `mix new` creates and no custom options.
- Lint with `mix credo` and its default checks. Do not add a `.credo.exs`.
- Code must pass `mix format --check-formatted`, `mix credo` and `mix compile --warnings-as-errors`, which includes the compiler's type warnings. `.github/workflows/elixir.yaml` runs these and `mix test` on pull requests for each Elixir project in its matrix, so add a new project to that matrix.

### Naming

- Elixir's own conventions already match the rest of ACS: `snake_case` for functions, variables and atoms, and `PascalCase` for modules.
- Constants are module attributes, such as `@ns_threshold`, not `SCREAMING_SNAKE_CASE` names.
- A function that returns a boolean ends in `?`, such as `valid?`. A function that raises instead of returning an error ends in `!`, such as `decode!`.

### Errors

- A function that can fail on bad input returns `{:ok, value}` or `{:error, reason}`. Data from the network is input, so decoding never raises. Add a `!` variant only where callers want one.
- Do not rescue errors broadly to keep a process alive. Let it crash and let its supervisor restart it.

### Processes

- Use processes for state that lives at run time (connections, caches, buffers), not to organise code. Plain functions run in the caller's process.
- A library takes options and does not read application configuration with `Application.get_env`. A library that needs processes gives the application a child spec for its supervision tree instead of starting its own.
- A library never stops the VM. It reports problems through return values, logs or `:telemetry`, and the application decides what to do.

### Docs, logs and tests

- Give every module a `@moduledoc` (`@moduledoc false` for internal modules), and every public function a `@doc` and a `@spec`. Use doctests where an example helps.
- Log with `Logger`, never with `IO.puts`.
- ExUnit test files mirror the path in `lib/`, so the tests for `lib/sparkplug_b/topic.ex` are in `test/sparkplug_b/topic_test.exs`. Use `async: true` unless a test touches global state.

### File headers

Each source file starts with a short comment block, then a blank line:

```elixir
# ACS Sparkplug B
# Sparkplug topic names
# Copyright 2026 University of Sheffield
```

Generated files keep the header their generator writes.

## Other languages

- **Rust.** Drivers and `lib/rs-edge-driver` must pass `cargo fmt --check` and `cargo clippy --all-targets --locked -- -D warnings`, which `.github/workflows/rust.yaml` runs on every Rust project. [Writing a Rust driver](rust-drivers.md) covers the rest.
- **Python, Java and shell.** There are no written rules beyond matching the code around your change.

## Next steps

- [Testing](testing.md) gives the test commands for each language and the CI workflows that run them.
- [Writing a central service](writing-a-service.md) applies the service rules to a real service.
- [CONTRIBUTING.md](../../CONTRIBUTING.md) explains how to open a pull request.
