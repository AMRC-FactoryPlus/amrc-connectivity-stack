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

  /* For a :ref function: keep the element for an id, or forget it. */
  set (id, el) {
    if (el) this.els.set(id, el)
    else this.els.delete(id)
  }

  /* Add `cls` to the element for `ms`. While it is lit, further flashes
   * are dropped, so a device that sends many times a second blinks
   * rather than staying lit. The element should carry `duration-700`
   * and a transition, so the colour comes at once and fades out. */
  flash (id, cls, ms) {
    const el = this.els.get(id)
    if (!el || this.timers.has(id)) return
    const classes = cls.split(' ')
    el.classList.remove('duration-700')
    el.classList.add(...classes)
    const timer = setTimeout(() => {
      el.classList.add('duration-700')
      el.classList.remove(...classes)
      this.timers.delete(id)
    }, ms)
    this.timers.set(id, { timer, cls: classes })
  }

  stop () {
    for (const t of this.timers.values()) clearTimeout(t.timer)
    this.timers.clear()
  }
}
