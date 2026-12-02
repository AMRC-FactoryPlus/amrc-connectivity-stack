<!--
  - Copyright (c) University of Sheffield AMRC 2026.
  -
  - The discovered address tree. A scan can list 50,000 items, so only the
  - rows in view are rendered. Rows are a fixed 28 px, which makes the
  - window a matter of arithmetic on the scroll position.
  -
  - Every string comes from the device, so it is rendered as text only.
  -
  - The value column shows each value as it was at the scan, in grey.
  - While live values are on, the value the Edge Agent last read replaces
  - it, and the tree reports which value rows are on screen so the panel
  - knows what to ask for.
  -->

<template>
  <div
      ref="scroller"
      class="relative flex-1 min-h-0 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-gray-400 rounded"
      tabindex="0"
      role="tree"
      :aria-label="label"
      :aria-activedescendant="focus ? row_dom_id(focus) : undefined"
      @scroll="on_scroll"
      @keydown="on_key"
  >
    <div :style="{ height: `${rows.length * ROW_HEIGHT}px`, minWidth: `${760 + nameWidth - NAME_MIN + addressWidth - ADDRESS_MIN}px` }" class="relative">
      <div
          v-for="row in window"
          :key="row.id"
          :id="row_dom_id(row.id)"
          role="treeitem"
          :aria-level="row.depth + 1"
          :aria-expanded="row.has_children ? row.open : undefined"
          :aria-selected="focus === row.id"
          :draggable="is_value(row.id)"
          class="absolute left-0 right-0 flex items-center gap-2 pr-2 text-xs border-b border-gray-100 dark:border-slate-800 cursor-default select-none"
          :class="row_class(row)"
          :style="{ top: `${row.index * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }"
          @click="on_click(row, $event)"
          @dblclick="is_usable(row.id) && $emit('use', row.id)"
          @dragstart="on_drag(row, $event)"
      >
        <input v-if="selectable && is_value(row.id)"
            type="checkbox"
            class="ml-1 size-3.5 shrink-0 accent-gray-800"
            :checked="checked.has(row.id)"
            :aria-label="`Select ${item(row.id).name}`"
            @click.stop="$emit('check', row.id)"
        />
        <span v-else-if="selectable" class="ml-1 w-3.5 shrink-0"></span>

        <!-- Name, indented by depth. The column widens with the tree, so a
           - wide or popped-out panel shows deep names in full, and every
           - row keeps the same width so the columns line up. -->
        <div class="flex items-center gap-1 min-w-0 shrink-0"
            :style="{ width: `${nameWidth}px`, paddingLeft: `${row.depth * 14}px` }">
          <button v-if="row.has_children"
              type="button"
              tabindex="-1"
              class="size-4 shrink-0 flex items-center justify-center text-gray-400 dark:text-slate-500 hover:text-gray-700 dark:hover:text-slate-200 dark:hover:text-slate-300"
              :aria-label="row.open ? 'Close' : 'Open'"
              @click.stop="$emit('toggle', row.id)"
          >
            <i class="fa-solid fa-chevron-right text-[9px] transition-transform" :class="row.open ? 'rotate-90' : ''"></i>
          </button>
          <span v-else class="size-4 shrink-0"></span>
          <i class="fa-solid text-[10px] shrink-0"
              :class="item(row.id).kind === 'folder' ? 'fa-folder text-gray-400 dark:text-slate-500' : 'fa-tag text-gray-500 dark:text-slate-400'"></i>
          <span class="truncate" :title="item(row.id).name">{{ item(row.id).name || item(row.id).id }}</span>
          <i v-if="item(row.id).more"
              class="fa-solid fa-ellipsis text-[10px] shrink-0 text-gray-400 dark:text-slate-500"
              title="The scan did not list what is inside this. Scan this branch to see it."
              aria-label="Not fully listed"></i>
        </div>

        <!-- Value: at scan in grey, live in black. Next to the name so it
           - stays in view in the docked panel. -->
        <span class="w-24 shrink-0 flex items-center gap-1 min-w-0 font-mono"
            :class="cells.get(row.id).live ? 'text-gray-900 dark:text-slate-50' : 'text-gray-400 dark:text-slate-500'"
            :title="cells.get(row.id).title"
            data-test="value">
          <i v-if="cells.get(row.id).error"
              class="fa-solid fa-triangle-exclamation shrink-0 text-[10px] text-amber-600 dark:text-amber-400"
              role="img" :aria-label="cells.get(row.id).error"></i>
          <span class="truncate">{{ cells.get(row.id).text }}</span>
        </span>

        <!-- Address -->
        <span class="font-mono truncate shrink-0 text-gray-600 dark:text-slate-300" :style="{ width: `${addressWidth}px` }" :title="address_text(row.id)">
          {{ address_text(row.id) }}
        </span>

        <span class="w-16 shrink-0 text-gray-500 dark:text-slate-400 truncate">{{ item(row.id).type ?? '' }}</span>
        <span class="w-6 shrink-0 text-gray-500 dark:text-slate-400">{{ item(row.id).access ?? '' }}</span>

        <!-- Mapped-to chip -->
        <span v-if="mapped(row.id).length"
            class="shrink-0 max-w-40 truncate rounded-full bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200 px-2 py-0.5"
            :title="mapped(row.id).map(m => `${m.device}: ${m.path.join(' / ')}`).join('\n')"
        >
          {{ chip_text(row.id) }}
        </span>

        <!-- Change badge -->
        <span v-if="change(row.id)"
            class="shrink-0 rounded px-1.5 py-0.5 font-medium"
            :class="change(row.id).class"
            :title="change(row.id).title"
        >{{ change(row.id).text }}</span>

        <span class="flex-1"></span>

        <!-- Row actions -->
        <button v-if="canBranch && is_branch(row.id)"
            type="button"
            tabindex="-1"
            class="shrink-0 hidden group-hover:inline rounded px-1.5 py-0.5 text-gray-600 dark:text-slate-300 hover:bg-gray-200 dark:hover:bg-slate-700"
            :class="focus === row.id ? '!inline' : ''"
            title="Scan this branch again"
            @click.stop="$emit('branch', row.id)"
        >Scan this branch</button>
        <button v-if="is_usable(row.id) && canUse"
            type="button"
            tabindex="-1"
            class="shrink-0 hidden group-hover:inline rounded px-1.5 py-0.5 text-gray-700 dark:text-slate-200 hover:bg-gray-800 dark:hover:bg-slate-200 hover:text-white dark:hover:text-slate-900"
            :class="focus === row.id ? '!inline' : ''"
            :title="useTitle"
            @click.stop="$emit('use', row.id)"
        >Use</button>
      </div>
    </div>
    <div v-if="!rows.length" class="p-4 text-center text-xs text-gray-400 dark:text-slate-500">{{ emptyText }}</div>
  </div>
</template>

<script>
import { ROW_HEIGHT } from '@/lib/scout/constants.js'
import { item_key, when_text } from '@/lib/scout/model.js'
import { live_value } from '@/lib/scout/live.js'
import { read_age_text } from '@/lib/scout/text.js'

/* Rows rendered beyond the visible area, so scrolling stays smooth. */
const OVERSCAN = 10

/* The name and address columns' width ranges. Width beyond what every
 * column needs at its minimum is shared between them, 40% to the name
 * and 60% to the address, because addresses are the longer of the two
 * (an OPC UA string node id carries the whole path). Each stops at its
 * maximum, so a popped-out panel shows both in full. */
const NAME_MIN = 224
const NAME_MAX = 480
const ADDRESS_MIN = 224
const ADDRESS_MAX = 720
const OTHER_COLUMNS = 352

/** The name and address columns' widths for a tree this wide. */
export function column_widths (tree_width) {
  const spare = Math.max(0, (tree_width || 0) - NAME_MIN - ADDRESS_MIN - OTHER_COLUMNS)
  const name = Math.min(NAME_MAX, NAME_MIN + spare * 0.4)
  const address = Math.min(ADDRESS_MAX, ADDRESS_MIN + spare - (name - NAME_MIN))
  return { name: Math.round(name), address: Math.round(address) }
}

export default {
  name: 'ScoutTree',

  props: {
    index:      { type: Object, required: true },
    rows:       { type: Array, required: true },
    /* Item key to the devices and metrics that use it. */
    usage:      { type: Map, default: () => new Map() },
    /* The re-scan diff, or null. */
    changes:    { type: Object, default: null },
    checked:    { type: Set, default: () => new Set() },
    /* The item to highlight, from the selected metric. */
    highlight:  { type: String, default: null },
    focus:      { type: String, default: null },
    selectable: { type: Boolean, default: false },
    canUse:     { type: Boolean, default: false },
    canBranch:  { type: Boolean, default: false },
    /* Folders can be used too, for a picker asked for a folder. */
    useFolders: { type: Boolean, default: false },
    useTitle:   { type: String, default: 'Use this address for the selected metric' },
    label:      { type: String, default: 'Discovered addresses' },
    emptyText:  { type: String, default: 'Nothing to show.' },
    /* When the scan finished, for the value at scan's tooltip. */
    scanTime:   { type: String, default: null },
    /* The trusted live values entry while live values are on, or null. */
    liveValues: { type: Object, default: null },
    /* The time now, in ms, for the age of a live value. */
    now:        { type: Number, default: 0 },
  },

  emits: ['toggle', 'check', 'use', 'branch', 'focus', 'select', 'visible'],

  data () {
    return { ROW_HEIGHT, NAME_MIN, ADDRESS_MIN, top: 0, height: 400, nameWidth: NAME_MIN, addressWidth: ADDRESS_MIN }
  },

  computed: {
    position () {
      return new Map(this.rows.map((r, i) => [r.id, i]))
    },

    window () {
      const first = Math.max(0, Math.floor(this.top / ROW_HEIGHT) - OVERSCAN)
      const last = Math.min(this.rows.length, Math.ceil((this.top + this.height) / ROW_HEIGHT) + OVERSCAN)
      const out = []
      for (let i = first; i < last; i++) out.push({ ...this.rows[i], index: i })
      return out
    },

    /* The value column of each rendered row. */
    cells () {
      return new Map(this.window.map(r => [r.id, this.value_cell(r.id)]))
    },

    /* The value items whose rows are on screen, without the overscan. */
    on_screen () {
      const first = Math.max(0, Math.floor(this.top / ROW_HEIGHT))
      const last = Math.min(this.rows.length, Math.ceil((this.top + this.height) / ROW_HEIGHT))
      const out = []
      for (let i = first; i < last; i++) {
        const it = this.item(this.rows[i].id)
        if (it?.kind === 'value') out.push(it)
      }
      return out
    },
  },

  watch: {
    on_screen: {
      handler (items, prev) {
        if (prev && items.length === prev.length && items.every((it, i) => it === prev[i])) return
        this.$emit('visible', items)
      },
      immediate: true,
    },
  },

  mounted () {
    this.measure()
    this.observer = new ResizeObserver(() => this.measure())
    this.observer.observe(this.$refs.scroller)
  },

  beforeUnmount () {
    this.observer?.disconnect()
  },

  methods: {
    measure () {
      this.height = this.$refs.scroller?.clientHeight || 400
      const widths = column_widths(this.$refs.scroller?.clientWidth)
      this.nameWidth = widths.name
      this.addressWidth = widths.address
    },

    on_scroll () {
      this.top = this.$refs.scroller.scrollTop
    },

    item (id) {
      return this.index.by_id.get(id)
    },

    is_value (id) {
      return this.item(id)?.kind === 'value'
    },

    /* A folder can be scanned again whether or not the scan listed its
     * children, because a folder at the depth cap, or one the driver was
     * not allowed to read, comes with `more` and no children. */
    is_branch (id) {
      const it = this.item(id)
      return it?.kind === 'folder' || it?.more === true
    },

    is_usable (id) {
      return this.is_value(id) || (this.useFolders && this.item(id)?.kind === 'folder')
    },

    row_dom_id (id) {
      return `scout-${this.$.uid}-row-${this.position.get(id)}`
    },

    address_text (id) {
      const it = this.item(id)
      if (typeof it.address !== 'string') return ''
      return it.path ? `${it.address}  ${it.path}` : it.address
    },

    mapped (id) {
      const it = this.item(id)
      return typeof it.address === 'string' ? (this.usage.get(item_key(it)) ?? []) : []
    },

    chip_text (id) {
      const list = this.mapped(id)
      const first = list[0]
      const name = first.path.at(-1)
      return list.length > 1 ? `${name} +${list.length - 1}` : name
    },

    /* The value column: the live value when there is one, else the
     * value at scan. */
    value_cell (id) {
      const it = this.item(id)
      const lv = this.liveValues && it?.kind === 'value' ? live_value(it, this.liveValues) : null
      const sample = it?.sample ?? null
      const at_scan = this.scanTime ? `Value at scan, ${when_text(this.scanTime)}` : 'Value at scan'
      if (lv?.error) {
        const age = read_age_text(lv.read, this.now)
        return {
          live: false,
          error: lv.error,
          text: sample ?? '',
          title: [`Live value: ${lv.error}`, age, sample != null ? `${at_scan}: ${sample}` : null]
            .filter(Boolean).join('\n'),
        }
      }
      if (lv) {
        const age = read_age_text(lv.read, this.now)
        return {
          live: true,
          error: null,
          text: lv.text ?? '',
          title: [lv.text ?? '', [age, lv.type].filter(Boolean).join(', ')].filter(Boolean).join('\n'),
        }
      }
      return {
        live: false,
        error: null,
        text: sample ?? '',
        title: sample != null ? `${sample}\n${at_scan}` : '',
      }
    },

    change (id) {
      const c = this.changes
      if (!c) return null
      if (c.added.has(id)) return { text: 'New', class: 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200', title: 'Not in the previous scan' }
      if (c.changed.has(id))
        return { text: 'Changed', class: 'bg-amber-100 dark:bg-amber-900 text-amber-800 dark:text-amber-200', title: `Changed: ${c.changed.get(id).join(', ')}` }
      if (c.renamed.has(id)) return { text: 'Renamed', class: 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-200', title: 'Same address, new name' }
      return null
    },

    row_class (row) {
      return [
        'group',
        row.id === this.highlight ? 'bg-amber-50 dark:bg-amber-950 ring-1 ring-inset ring-amber-300 dark:ring-amber-800' : '',
        row.id === this.focus ? 'bg-gray-200 dark:bg-slate-700/70' : 'hover:bg-gray-100 dark:hover:bg-slate-800',
      ]
    },

    on_click (row, event) {
      this.$emit('focus', row.id)
      this.$emit('select', row.id, event)
    },

    on_drag (row, event) {
      const it = this.item(row.id)
      event.dataTransfer.effectAllowed = 'copy'
      event.dataTransfer.setData('application/x-acs-scout-item', it.id)
      event.dataTransfer.setData('text/plain', it.address ?? '')
    },

    /** Scroll a row into view. */
    scroll_to (id) {
      const i = this.position.get(id)
      const el = this.$refs.scroller
      if (i == null || !el) return
      const y = i * ROW_HEIGHT
      if (y < el.scrollTop || y + ROW_HEIGHT > el.scrollTop + el.clientHeight)
        el.scrollTop = Math.max(0, y - el.clientHeight / 2)
      this.top = el.scrollTop
    },

    focus_tree () {
      this.$refs.scroller?.focus()
    },

    /* Arrow keys move, Right and Left open and close, Enter uses the item
     * for the selected metric, Space ticks it for bulk mapping. These are
     * the keyboard equivalents of clicking and dragging. */
    on_key (event) {
      const i = this.focus != null ? this.position.get(this.focus) : -1
      const row = i >= 0 ? this.rows[i] : null
      const go = j => {
        const r = this.rows[Math.max(0, Math.min(this.rows.length - 1, j))]
        if (!r) return
        this.$emit('focus', r.id)
        this.$nextTick(() => this.scroll_to(r.id))
      }
      switch (event.key) {
        case 'ArrowDown': go(i + 1); break
        case 'ArrowUp': go(i - 1); break
        case 'Home': go(0); break
        case 'End': go(this.rows.length - 1); break
        case 'ArrowRight':
          if (row?.has_children && !row.open) this.$emit('toggle', row.id)
          else go(i + 1)
          break
        case 'ArrowLeft':
          if (row?.has_children && row.open) this.$emit('toggle', row.id)
          else if (row) {
            const parent = this.item(row.id).parent
            if (this.position.has(parent)) go(this.position.get(parent))
          }
          break
        case 'Enter':
          if (row && this.is_usable(row.id)) this.$emit('use', row.id)
          break
        case ' ':
          if (row && this.selectable && this.is_value(row.id)) this.$emit('check', row.id)
          break
        default:
          return
      }
      event.preventDefault()
    },
  },
}
</script>
