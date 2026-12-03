/*
 * ACS Admin
 * Keeps every loading placeholder's wave in step
 * Copyright 2026 University of Sheffield
 */

/* A CSS animation starts when its element appears, so placeholders
 * added at different times would wave out of step. Starting each at
 * the document's time origin puts them all at the same point. */
export const vWave = {
    mounted (el) {
        for (const a of el.getAnimations?.() ?? []) a.startTime = 0
    },
}
