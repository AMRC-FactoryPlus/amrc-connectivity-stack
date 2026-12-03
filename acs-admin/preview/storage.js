/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* The preview runs on the dev server's address, as the real Admin
 * does, so it would share the browser's storage with it: pins and the
 * tree's open rows seeded here would show up in the real Data
 * Explorer. Every key the preview reads or writes gets its own prefix
 * instead. main.js imports this before anything else. Not part of the
 * shipped application. */

const PREFIX = 'acs-preview:'
const { getItem, setItem, removeItem } = Storage.prototype

Storage.prototype.getItem = function (key) { return getItem.call(this, PREFIX + key) }
Storage.prototype.setItem = function (key, value) { return setItem.call(this, PREFIX + key, value) }
Storage.prototype.removeItem = function (key) { return removeItem.call(this, PREFIX + key) }
