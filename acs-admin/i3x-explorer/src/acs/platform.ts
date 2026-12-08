// ACS: shortcut keys as this computer names them, ⌘ on a Mac and Ctrl
// elsewhere, for tooltips that name a shortcut.

type Nav = { platform?: string; userAgentData?: { platform?: string } }

export function isMac(nav: Nav | undefined = globalThis.navigator as Nav | undefined): boolean {
  const platform = nav?.userAgentData?.platform ?? nav?.platform ?? ''
  return /Mac|iPhone|iPad|iPod/i.test(platform)
}

/** A shortcut as a tooltip names it: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export function shortcut(key: string, nav?: Nav): string {
  return isMac(nav) ? `⌘${key}` : `Ctrl+${key}`
}
