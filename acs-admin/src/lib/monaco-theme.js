/*
 * Copyright (c) University of Sheffield AMRC 2026.
 */

/* Monaco has its own theme system, entirely separate from the
 * console's CSS variables, so its stock "vs-dark" (a VSCode-style
 * #1e1e1e) would sit inside a page that's otherwise true black. This
 * defines a dark theme that matches main.css's .dark palette, and a
 * helper to pick a Monaco theme name from the console's resolved
 * theme ('light' | 'dark').
 *
 * monaco.editor.setTheme (which vue-monaco calls when its `theme` prop
 * changes) is global - one theme for every editor on the page - so
 * this only needs defining once, in whichever editor mounts first.
 */

const ACS_DARK_THEME = 'acs-dark'

let defined = false

export function define_acs_dark_theme (monaco) {
    if (defined) return
    defined = true

    monaco.editor.defineTheme(ACS_DARK_THEME, {
        base: 'vs-dark',
        inherit: true,
        rules: [],
        colors: {
            'editor.background': '#000000',
            'editor.foreground': '#ffffff',
            'editorLineNumber.foreground': '#888888',
            'editorLineNumber.activeForeground': '#ffffff',
            'editorGutter.background': '#000000',
            'editorCursor.foreground': '#ffffff',
        },
    })
}

export function monaco_theme_for (resolved_theme) {
    return resolved_theme === 'dark' ? ACS_DARK_THEME : 'vs'
}
