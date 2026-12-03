# Dark mode: move every component onto CSS variable tokens

## Background

`components.json`, `tailwind.config.js` and `main.css` already have shadcn-vue's
`cssVariables: true` convention wired up (`:root` / `.dark` HSL token pairs,
`tailwind.config.js` colors pointing at `hsl(var(--x))`). The dark palette is
the Vercel-style true black/white one agreed in `preview/dark-theme-mockup.html`
and spot-checked in `preview/sidebar-fixed-check.png`.

No component code has been converted yet - only the token plumbing exists.
The earlier dark-mode retrofit (`5268a394`) hardcoded `slate-*` colours with
`dark:` variants across ~230 files, and that's still what's live. This plan
moves those files over to the semantic tokens.

## Scope check

- ~230 files reference `dark:` classes.
- ~204 files reference `slate-*` colours directly.
- ~25 of those have slate classes with no `dark:` counterpart - likely misses
  from the earlier retrofit, not intentional fixed colours. Default to
  tokenising these too; only leave one as a literal colour if it's clearly
  decorative (e.g. a fixed illustration/chart colour) rather than structural.
- ~150 occurrences use status colours (red/amber/green/blue) for
  badges/pills/alerts - these are not part of shadcn's base token set.

**Decision:** add dedicated `--success` / `--warning` / `--info` tokens
alongside the existing `--destructive`, rather than leaving status colours as
literal `red-600 dark:red-400`-style pairs. Soft/tinted badge usage (e.g.
`bg-red-100 text-red-800` light / `bg-red-950 text-red-300` dark) should
become opacity modifiers on the same solid token (`bg-destructive/10
text-destructive`) rather than separate "soft" variables.

**End state:** no component should reference `slate-*` for structural
background/text/border/ring/divide colour, and no component should reference
raw `red-*`/`amber-*`/`green-*`/`blue-*` for status colour. Everything routes
through the semantic tokens.

## Phase 0 - extend the token set

In `src/assets/main.css` (`:root` and `.dark`) and `tailwind.config.js`:

- Add `--success` / `--success-foreground`
- Add `--warning` / `--warning-foreground`
- Add `--info` / `--info-foreground`

Follow the same convention as the existing `--destructive` pair: solid light
colour + light-mode foreground in `:root`, desaturated/darker fill + white
foreground in `.dark`. Wire each into `tailwind.config.js`'s `colors` map the
same way `destructive` is wired.

## Phase 1 - sidebar, for real

Convert these from hardcoded `dark:slate-*` to `bg-sidebar` /
`text-sidebar-foreground` / `border-sidebar-border` / etc:

- `src/components/ui/sidebar/*.vue`
- `src/components/Nav/EdgeClusterList.vue`, `src/components/Nav/NodeList.vue`
- `src/components/SidebarDetail.vue`
- `src/pages/AccessControl/Groups/GroupManagementSidebar.vue`
- `src/pages/AccessControl/Permissions/PermissionManagementSidebar.vue`
- `src/pages/AccessControl/Principals/PrincipalManagementSidebar.vue`

This is the one area already visually validated via the mockup
(`sidebar-fixed-check.png`), so the real conversion should just confirm what
we already expect. Check against the running dev server afterwards.

## Phase 2 - `ui/` primitives (~45 files)

Highest leverage - nearly every page composes from these, so converting them
cleans up most of the app's surface area for free:

Card, Button, Dialog, Sheet, Popover, Dropdown-menu, Select, Combobox,
Command, Table, Tabs, Breadcrumb, Alert, Badge, Checkbox, Switch, Separator,
Skeleton, Tags-input, Tooltip, Alert-dialog.

Example mapping (from `Card.vue`):

```
border-slate-200 bg-white text-slate-950
dark:border-slate-800 dark:bg-slate-950 dark:text-slate-50
```
becomes
```
border-border bg-card text-card-foreground
```

## Phase 3 - shared cross-cutting components

Mix structural neutrals with the new status tokens, so need per-file
attention rather than mechanical replace:

- `DetailCard.vue`, `EmptyState.vue`, `PageGate.vue`, `ObjectSelector/ObjectSelector.vue`
- Status-pill family: `KindBadge.vue`, `StatusPill.vue`, `StaleHostPill.vue`,
  `PlacementPill.vue`, `GatewayDepot/StatePill.vue`

## Phase 4 - feature areas, largest first

1. `Datasets/*` (~40 files, by far the biggest - components + addons +
   builder + compare + kiosk + list + page + timeline)
2. `EdgeManager/*` (OriginMapEditor, Scout, Connections, Nodes) +
   `GatewayDepot/*`
3. `Schemas/*`, `ISA95/*`
4. `AccessControl/*`, `ConfigDB/*`
5. `Units/*`, `Bridges/*`, `CassetteDecks/*`, `Files.vue`
6. Top-level: `App.vue`, `Activity.vue`, `Explorer/ExplorerFrame.vue`

## Phase 5 - sweep and verify

```
grep -rE "dark:(bg|text|border)-slate|dark:(bg|text|border)-(red|amber|green|blue)" src
```
should return nothing. Spot-check each feature area in the running dev
server against the light/dark/system theme toggle.

## Commits

Each phase is its own commit, per the repo's "logical commits" convention.
