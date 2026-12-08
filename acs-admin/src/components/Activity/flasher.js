/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Colour an element for a moment when its device sends. This touches
 * the element's classes directly rather than going through Vue, as a
 * busy i3X stream sends many updates a second and the page redraws
 * at most five times a second. */

export class Flasher {
  constructor () {
    this.els = new Map()
    this.timers = new Map()
  }

  /* For a :ref function: keep the element for an id, or forget it.
   * A row can move to another element (the table view moves rows
   * between its tables), and Vue may give the new element before it
   * clears the old one, so a clear only forgets an element that has
   * left the page. */
  set (id, el) {
    if (el) this.els.set(id, el)
    else if (!this.els.get(id)?.isConnected) this.els.delete(id)
  }

  /* Add `cls` to the element for `ms`, at once, then let it fade out
   * over the element's own transition (`duration-700`). The transition
   * is off while the colour comes on, so it does not fade in. While it
   * is lit, further flashes are dropped, so a device that sends many
   * times a second blinks rather than staying lit. */
  flash (id, cls, ms) {
    const el = this.els.get(id)
    if (!el?.isConnected || this.timers.has(id)) return
    const classes = cls.split(' ')
    el.style.transitionDuration = '0s'
    el.classList.add(...classes)
    const timer = setTimeout(() => {
      el.style.transitionDuration = ''
      el.classList.remove(...classes)
      this.timers.delete(id)
    }, ms)
    this.timers.set(id, { timer, cls: classes })
  }

  stop () {
    for (const [id, t] of this.timers) {
      clearTimeout(t.timer)
      const el = this.els.get(id)
      if (el) el.style.transitionDuration = ''
    }
    this.timers.clear()
  }
}
