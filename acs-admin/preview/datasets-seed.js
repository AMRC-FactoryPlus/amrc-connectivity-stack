/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Seeds the Datasets surfaces' saved view and pins. main.js imports
 * this before anything else, because the pins store reads
 * localStorage once, when its module loads. Not part of the shipped
 * application. */

import { open_state, pin_keys } from './datasets-fixtures.js'

const query = new URL(window.location.hash.slice(1), window.location.origin).searchParams
const surface = query.get('surface') ?? ''

if (surface.startsWith('datasets') || (surface === 'nav' && query.get('page') === 'datasets')) {
  const fresh = query.get('fresh') === '1'
  try {
    localStorage.setItem('acs-admin.datasets.tree', JSON.stringify(fresh ? {} : { zoom: 'hours', open: open_state(), label_w: 380 }))
    localStorage.setItem('acs-admin.datasets.pins', JSON.stringify(fresh ? {} : { tree: pin_keys() }))
  }
  catch { /* storage blocked */ }
}
