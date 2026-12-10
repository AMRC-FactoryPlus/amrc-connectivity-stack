# Derived metrics rule library

This library is the rule engine for derived metrics in the Edge Agent. The design is in [`docs/design/2026-12-01-derived-metrics-design.md`](../../docs/design/2026-12-01-derived-metrics-design.md).

## Build and test

The library is TypeScript and uses nothing specific to Node. It has three consumers, and each loads it differently.

| Consumer | How it loads the library |
|---|---|
| The Edge Agent's Jest tests | `acs-edge/jest.config.ts` maps the package to `lib/index.ts`, and ts-jest compiles it with the agent's sources |
| The Edge Agent image | `acs-edge/Dockerfile` runs `npm run build`, which writes the ES module build to `dist`, before the agent installs its dependencies |
| The Admin UI | `acs-admin/vite.config.js` and `acs-admin/vitest.config.js` alias the package to `lib/index.ts` |

Run the tests with Node 22 or later:

```sh
npm install
npm test
```
