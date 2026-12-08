/*
 * ACS Admin
 * The modifier key shortcuts use on this computer: ⌘ on a Mac, Ctrl elsewhere
 * Copyright 2026 University of Sheffield
 */

/** True on macOS, iOS and iPadOS, where shortcuts use ⌘. */
export function is_mac (nav = globalThis.navigator) {
    const platform = nav?.userAgentData?.platform ?? nav?.platform ?? "";
    return /Mac|iPhone|iPad|iPod/i.test(platform);
}

/** The shortcut key's name: "⌘" on a Mac, "Ctrl" elsewhere. */
export function mod_key (nav) {
    return is_mac(nav) ? "⌘" : "Ctrl";
}

/** A shortcut as shown: "⌘K" on a Mac, "Ctrl K" elsewhere. */
export function shortcut_label (key, nav) {
    return is_mac(nav) ? `⌘${key}` : `Ctrl ${key}`;
}

/** True when the event has the shortcut key (⌘ on a Mac, Ctrl
 * elsewhere) held. On a Mac Ctrl-click opens the context menu, so it
 * does not count. */
export function mod_held (event, nav) {
    return Boolean(is_mac(nav) ? event.metaKey : event.ctrlKey);
}
