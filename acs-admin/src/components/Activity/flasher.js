/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Colour an element for a moment when its device sends. This touches
 * the element's classes directly rather than going through Vue, as a
 * busy i3X stream sends many updates a second and the page redraws
 * only once a second. */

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

  /* Add `cls` to the element for `ms`. A new flash on the same element
   * replaces the old one. The element should carry `duration-700` and a
   * transition, so the colour comes at once and fades out. */
  flash (id, cls, ms) {
    const el = this.els.get(id)
    if (!el) return
    const old = this.timers.get(id)
    if (old) {
      clearTimeout(old.timer)
      el.classList.remove(...old.cls)
    }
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
