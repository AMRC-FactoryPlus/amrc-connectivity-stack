/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

import { computed, onBeforeUnmount, ref } from 'vue'
import { useKeyModifier } from '@vueuse/core'
import { is_mac, mod_held } from '@/lib/platform.js'

/* Moves under this many px count as a click, not a drag. */
const CLICK_SLOP = 4

/**
 * Drag a scrolling frame to move it, as a map moves: the content
 * follows the pointer sideways and up and down. The timelines use it so
 * a plain drag moves through time, and ⌘-drag (Ctrl-drag off a Mac)
 * selects instead.
 *
 * `frame` is a ref to the element that scrolls. `start(event)` begins a
 * pan from a pointerdown. A press that does not move calls `onClick`.
 * `selecting` is true while the selection key is held, and `cursor` is
 * the Tailwind class for the lanes: grab, grabbing or crosshair.
 */
export function useDragPan (frame, { onClick } = {}) {
  const panning = ref(false)
  const key = useKeyModifier(is_mac() ? 'Meta' : 'Control', { initial: false })
  const selecting = computed(() => Boolean(key.value))
  const cursor = computed(() => panning.value ? 'cursor-grabbing'
    : selecting.value ? 'cursor-crosshair' : 'cursor-grab')

  // Where the press was, and the frame's scroll then.
  let from = null

  function start (e) {
    const el = frame.value
    if (!el) return
    // No text selection or native drag while panning.
    e.preventDefault()
    from = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false }
    panning.value = true
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end, { once: true })
    window.addEventListener('pointercancel', end, { once: true })
  }

  function move (e) {
    const el = frame.value
    if (!from || !el) return
    const dx = e.clientX - from.x
    const dy = e.clientY - from.y
    if (!from.moved && Math.hypot(dx, dy) < CLICK_SLOP) return
    from.moved = true
    el.scrollLeft = from.left - dx
    el.scrollTop = from.top - dy
  }

  function end () {
    stop()
    const clicked = from && !from.moved
    from = null
    panning.value = false
    if (clicked) onClick?.()
  }

  function stop () {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  }
  onBeforeUnmount(stop)

  return { start, panning, selecting, cursor, wants_select: mod_held }
}
