/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * Opens the ⌘K search from anywhere, as the i3X Explorer's filter box
 * does with Enter: App.vue binds the dialog to this state.
 */

import { reactive } from 'vue'

export const hierarchy_search = reactive({ open: false, query: '' })

/** Open the search with this text already typed. */
export function open_hierarchy_search (query = '') {
    hierarchy_search.query = String(query ?? '')
    hierarchy_search.open = true
}
