import { useState, useEffect, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useConnectionStore } from '../../stores/connection'
import { POLL_OPTIONS, useExplorerStore } from '../../stores/explorer'
import { useDiffStore } from '../../stores/diff'
import { performConnect, performDisconnect } from '../../services/connection'
import { cancelOAuthSignIn } from '../../auth/oauthSession'
import { clearCatalogCache } from '../../data/catalogData'
import { setPerfTraceEnabled } from '../../diagnostics/perfTrace'
import { usePerfTraceEnabled } from '../../diagnostics/PerfProfiler'
import { SearchModal } from '../search/SearchModal'
import { AboutDialog } from './AboutDialog'
import { CheckIcon, RedirectIcon, BlockedIcon, CameraIcon, NewWindowIcon } from '../common/icons'
import { Spinner } from '../common/Spinner'
import iconPng from '/icon.png'
import { acsHost } from '../../acs/host' // ACS
import { useSearchDialog } from '../../acs/searchDialog' // ACS

type Theme = 'light' | 'dark'

function getInitialTheme(): Theme {
  // ACS: framed by the Manager UI, start in its theme.
  if (acsHost) return acsHost.theme()
  const saved = localStorage.getItem('i3x-theme')
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function Toolbar() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const [showSettingsMenu, setShowSettingsMenu] = useState(false)
  const [showSnapshotMenu, setShowSnapshotMenu] = useState(false)
  // ACS: shared with the tree's filter box, which opens the dialog too.
  const showSearch = useSearchDialog(s => s.open)
  const searchQuery = useSearchDialog(s => s.initialQuery)
  const openSearch = useSearchDialog(s => s.openSearch)
  const closeSearch = useSearchDialog(s => s.closeSearch)
  const [showAbout, setShowAbout] = useState(false)
  const perfTraceEnabled = usePerfTraceEnabled()
  // One hidden file input serves both load actions; this ref says which one is pending.
  const snapshotFileTarget = useRef<'baseline' | 'comparison'>('baseline')
  const snapshotFileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('i3x-theme', theme)
  }, [theme])

  // ACS: hosted, the Manager UI's own theme toggle drives this app's
  // theme live; the toggle button below is hidden in that case.
  useEffect(() => {
    if (!acsHost) return
    const unregister = acsHost.onThemeChange?.(t => setTheme(t))
    return () => unregister?.()
  }, [])

  const toggleTheme = () => setTheme(t => t === 'dark' ? 'light' : 'dark')
  // Shallow picks, not bare store hooks: a bare hook re-renders the toolbar on
  // every store write. Actions are stable refs, so including them is free.
  const {
    serverUrl,
    isConnected,
    isConnecting,
    signInPending,
    error,
    setShowConnectionDialog,
    redirectNotice,
    setRedirectNotice,
    unsupportedServer,
    setUnsupportedServer
  } = useConnectionStore(useShallow(s => ({
    serverUrl: s.serverUrl,
    isConnected: s.isConnected,
    isConnecting: s.isConnecting,
    signInPending: s.signInPending,
    error: s.error,
    setShowConnectionDialog: s.setShowConnectionDialog,
    redirectNotice: s.redirectNotice,
    setRedirectNotice: s.setRedirectNotice,
    unsupportedServer: s.unsupportedServer,
    setUnsupportedServer: s.setUnsupportedServer
  })))

  const { pollIntervalMs, setPollIntervalMs, catalogCacheEnabled, setCatalogCacheEnabled, triggerManualRefresh, sidebarCollapsed, toggleSidebar, goBack, goForward, selectItem } = useExplorerStore(useShallow(s => ({
    pollIntervalMs: s.pollIntervalMs,
    setPollIntervalMs: s.setPollIntervalMs,
    catalogCacheEnabled: s.catalogCacheEnabled,
    setCatalogCacheEnabled: s.setCatalogCacheEnabled,
    triggerManualRefresh: s.triggerManualRefresh,
    sidebarCollapsed: s.sidebarCollapsed,
    toggleSidebar: s.toggleSidebar,
    goBack: s.goBack,
    goForward: s.goForward,
    selectItem: s.selectItem
  })))
  const objectCount = useExplorerStore(s => s.allObjects.length)
  // ACS: the tree's relationship toggles live in the settings menu.
  const showRelationshipsInTree = useExplorerStore(s => s.showRelationshipsInTree)
  const toggleShowRelationshipsInTree = useExplorerStore(s => s.toggleShowRelationshipsInTree)
  const showComponentsInTree = useExplorerStore(s => s.showComponentsInTree)
  const toggleShowComponentsInTree = useExplorerStore(s => s.toggleShowComponentsInTree)
  const {
    snapshotBusy,
    hasBaseline,
    hasComparison,
    captureAndSave,
    loadBaselineFile,
    loadComparisonFile,
    clearComparison,
    openDiffView,
    clearBaseline,
  } = useDiffStore(useShallow(s => ({
    snapshotBusy: s.busy,
    hasBaseline: s.baseline !== null,
    hasComparison: s.comparison !== null,
    captureAndSave: s.captureAndSave,
    loadBaselineFile: s.loadBaselineFile,
    loadComparisonFile: s.loadComparisonFile,
    clearComparison: s.clearComparison,
    openDiffView: s.openView,
    clearBaseline: s.clearBaseline,
  })))

  // Clearing the selection is what "Home" means: the main panel renders its
  // Home shell whenever nothing is selected and no page is open. Selecting is
  // enough to leave the diff or insights page too, since a selection stop
  // carries no page, even when the selection itself doesn't change.
  const showHome = () => selectItem(null)

  const handleSnapshotFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset so picking the same file again re-fires the change event.
    e.target.value = ''
    if (!file) return
    if (snapshotFileTarget.current === 'baseline') void loadBaselineFile(file)
    else void loadComparisonFile(file)
  }

  const pickSnapshotFile = (target: 'baseline' | 'comparison') => {
    snapshotFileTarget.current = target
    setShowSnapshotMenu(false)
    snapshotFileInput.current?.click()
  }
  const canGoBack = useExplorerStore(s => s.historyIndex > 0)
  const canGoForward = useExplorerStore(s => s.historyIndex < s.history.length - 1)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        if (isConnected) openSearch()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isConnected, openSearch])

  // X1/X2, the side buttons on most mice. Electron only, in the web build they
  // drive the browser's own history and taking them over would strand the SPA.
  useEffect(() => {
    if (!window.electronAPI) return
    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault()
        goBack()
      } else if (e.button === 4) {
        e.preventDefault()
        goForward()
      }
    }
    window.addEventListener('mouseup', handleMouseUp)
    return () => window.removeEventListener('mouseup', handleMouseUp)
  }, [goBack, goForward])

  // The flows live in services/connection.ts so the connection dialog can
  // re-run them on Save-while-connected.
  const handleConnect = () => performConnect()
  const handleDisconnect = () => performDisconnect()

  return (
    <div className="h-12 bg-i3x-surface border-b border-i3x-border flex items-center px-3 gap-2 sm:gap-3 drag-region flex-shrink-0">
      {/* macOS traffic light spacing */}
      {window.electronAPI?.platform === 'darwin' && <div className="w-16" />}

      {/* ACS: framed by the Manager UI, which has its own header, so no
          logo and name; About is in the settings menu instead. */}
      {!acsHost && <button
        onClick={() => setShowAbout(true)}
        title="About i3X Explorer"
        className="no-drag flex items-center gap-2 rounded px-1 py-1 hover:bg-i3x-bg transition-colors motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-i3x-primary"
      >
        <img src={iconPng} alt="" className="w-5 h-5" />
        <h1 className="hidden md:block text-sm font-semibold text-i3x-text whitespace-nowrap">i3X Explorer</h1>
      </button>}

      <button
        onClick={toggleSidebar}
        title={sidebarCollapsed ? 'Show the tree panel' : 'Hide the tree panel'}
        aria-label={sidebarCollapsed ? 'Show tree panel' : 'Hide tree panel'}
        className="no-drag p-1.5 rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <line x1="9" y1="3" x2="9" y2="21" />
          {/* Fill the side rail when expanded so the icon reads as "panel shown" */}
          {!sidebarCollapsed && <rect x="3" y="3" width="6" height="18" fill="currentColor" stroke="none" />}
        </svg>
      </button>

      <button
        onClick={showHome}
        title="Home: deselect and show the model overview"
        aria-label="Home"
        className="no-drag p-1.5 rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors motion-reduce:transition-none"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5 9.5V21h14V9.5" />
        </svg>
      </button>

      <button
        onClick={goBack}
        disabled={!canGoBack}
        title="Back to the previous page"
        aria-label="Back"
        className="no-drag p-1.5 rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-i3x-text-muted"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </svg>
      </button>

      <button
        onClick={goForward}
        disabled={!canGoForward}
        title="Forward to the next page"
        aria-label="Forward"
        className="no-drag p-1.5 rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-i3x-text-muted"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="5" y1="12" x2="19" y2="12" />
          <polyline points="12 5 19 12 12 19" />
        </svg>
      </button>

      <div className="flex-1 flex items-center gap-2 min-w-0">
        {/* ACS: the Manager UI chooses the server and signs in; the status bar shows the URL. */}
        {!acsHost && <button
          onClick={() => setShowConnectionDialog(true)}
          title={serverUrl ? `${serverUrl}: click to change server settings` : 'Configure the server connection'}
          className="px-3 py-1.5 text-xs font-mono bg-i3x-bg rounded border border-i3x-border hover:border-i3x-primary transition-colors motion-reduce:transition-none truncate min-w-0 max-w-[10rem] sm:max-w-sm lg:max-w-2xl"
        >
          {serverUrl || 'Click to configure'}
        </button>}

        {!isConnected ? (
          <>
            <button
              onClick={handleConnect}
              title="Connect to the server"
              disabled={isConnecting || !serverUrl}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-i3x-primary text-white rounded hover:bg-i3x-primary/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isConnecting ? <><Spinner size={11} /> Connecting…</> : 'Connect'}
            </button>
            {isConnecting && signInPending && (
              <button
                onClick={() => cancelOAuthSignIn()}
                title="Stop waiting for the sign-in window"
                className="px-3 py-1.5 text-xs text-i3x-text-muted rounded border border-i3x-border hover:text-i3x-text hover:border-i3x-primary transition-colors"
              >
                Cancel sign-in
              </button>
            )}
          </>
        ) : !acsHost && (
          <button
            onClick={handleDisconnect}
            title="Disconnect from the server and stop its subscriptions"
            className="px-3 py-1.5 text-xs bg-i3x-error/20 text-i3x-error rounded hover:bg-i3x-error/30 transition-colors"
          >
            Disconnect
          </button>
        )}
        {/* ACS: the Search button is beside the tree's filter box (TreeView.tsx). */}
      </div>

      {/* Snapshot camera + settings gear + theme toggle. Connection status,
          counts and the Developer button now live in the bottom status bar. */}
      <div className="flex items-center no-drag flex-shrink-0">
        <input
          ref={snapshotFileInput}
          type="file"
          accept=".gz,.json,application/gzip,application/json"
          className="hidden"
          onChange={handleSnapshotFile}
        />
        <button
          onClick={() => {
            if (window.electronAPI) window.electronAPI.openNewWindow()
            else if (acsHost) acsHost.openNewWindow() // ACS
            else window.open(window.location.href, '_blank')
          }}
          title="Open a new window (Ctrl+N / ⌘N)"
          aria-label="New window"
          className="w-7 h-7 flex items-center justify-center rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors motion-reduce:transition-none"
        >
          <NewWindowIcon size={16} />
        </button>
        <div className="relative">
          <button
            onClick={() => setShowSnapshotMenu(m => !m)}
            title="Snapshots: save the catalog to a file, or diff against a saved one"
            aria-label="Snapshot and diff"
            className="relative w-7 h-7 flex items-center justify-center rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors motion-reduce:transition-none"
          >
            <CameraIcon size={16} />
            {/* A baseline is loaded and diffable, worth a quiet marker. */}
            {hasBaseline && (
              <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-i3x-primary" />
            )}
          </button>
          {showSnapshotMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSnapshotMenu(false)} />
              <div className="absolute right-0 top-9 z-50 bg-i3x-surface border border-i3x-border rounded-lg shadow-xl w-64 py-1">
                <button
                  onClick={() => { void captureAndSave(); setShowSnapshotMenu(false) }}
                  disabled={!isConnected || objectCount === 0 || snapshotBusy === 'saving'}
                  title="Writes the already-fetched catalog to a file, no new requests. Refresh first if you want it fresher."
                  className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {snapshotBusy === 'saving'
                    ? 'Saving snapshot…'
                    : `Save snapshot (${objectCount.toLocaleString()} objects)`}
                </button>
                <button
                  onClick={() => pickSnapshotFile('baseline')}
                  title="Load a saved snapshot as a baseline and compare it with the live catalog"
                  className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                >
                  Load baseline & diff…
                </button>
                {hasBaseline && (
                  <>
                    <div className="border-t border-i3x-border my-1" />
                    <button
                      onClick={() => { openDiffView(); setShowSnapshotMenu(false) }}
                      title="Show the differences between the baseline and the current catalog"
                      className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                    >
                      View diff
                    </button>
                    <button
                      onClick={() => pickSnapshotFile('comparison')}
                      title="Diff the baseline against another snapshot file instead of the live catalog"
                      className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                    >
                      Compare against second file…
                    </button>
                    {hasComparison && (
                      <button
                        onClick={() => { clearComparison(); setShowSnapshotMenu(false) }}
                        title="Drop the second file and diff against the live catalog again"
                        className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                      >
                        Compare against live catalog
                      </button>
                    )}
                    <button
                      onClick={() => { clearBaseline(); setShowSnapshotMenu(false) }}
                      title="Unload the baseline snapshot and free its memory"
                      className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                    >
                      Clear baseline
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        <div className="relative">
          <button
            onClick={() => setShowSettingsMenu(m => !m)}
            title="Settings: tree relationships, refresh interval, catalog cache, performance tracing"
            aria-label="Settings"
            className="w-7 h-7 flex items-center justify-center rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors motion-reduce:transition-none"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          {showSettingsMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSettingsMenu(false)} />
              <div className="absolute right-0 top-9 z-50 bg-i3x-surface border border-i3x-border rounded-lg shadow-xl w-56 py-1">
                {/* ACS: moved here from above the tree, as ticked options. */}
                <button
                  onClick={toggleShowRelationshipsInTree}
                  aria-pressed={showRelationshipsInTree}
                  title="Also show each object's non-hierarchical relationships in the tree, grouped by relationship type"
                  className={`w-full text-left px-3 py-2 text-xs hover:bg-i3x-bg transition-colors flex items-center justify-between ${
                    showRelationshipsInTree ? 'text-i3x-primary' : 'text-i3x-text'
                  }`}
                >
                  Graph Relationships
                  {showRelationshipsInTree && <CheckIcon size={13} />}
                </button>
                <button
                  onClick={toggleShowComponentsInTree}
                  aria-pressed={showComponentsInTree}
                  title="Show each object's components (HasComponent) in the tree"
                  className={`w-full text-left px-3 py-2 text-xs hover:bg-i3x-bg transition-colors flex items-center justify-between ${
                    showComponentsInTree ? 'text-i3x-primary' : 'text-i3x-text'
                  }`}
                >
                  Component Relationships
                  {showComponentsInTree && <CheckIcon size={13} />}
                </button>
                <div className="border-t border-i3x-border my-1" />
                {POLL_OPTIONS.map(opt => (
                  <button
                    key={opt.ms}
                    onClick={() => { setPollIntervalMs(opt.ms); setShowSettingsMenu(false) }}
                    title={`Set the background refresh interval: ${opt.label}`}
                    className={`w-full text-left px-3 py-2 text-xs hover:bg-i3x-bg transition-colors flex items-center justify-between ${
                      pollIntervalMs === opt.ms ? 'text-i3x-primary' : 'text-i3x-text'
                    }`}
                  >
                    {opt.label}
                    {pollIntervalMs === opt.ms && <CheckIcon size={13} />}
                  </button>
                ))}
                <div className="border-t border-i3x-border my-1" />
                <button
                  onClick={() => { triggerManualRefresh(); setShowSettingsMenu(false) }}
                  title="Re-fetch the catalog and expanded branches from the server now"
                  disabled={!isConnected}
                  className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Refresh now
                </button>
                <div className="border-t border-i3x-border my-1" />
                <button
                  onClick={() => setCatalogCacheEnabled(!catalogCacheEnabled)}
                  title="Keeps the last catalog per server on this device (names and hierarchy only, never credentials) so reconnecting paints instantly."
                  className={`w-full text-left px-3 py-2 text-xs hover:bg-i3x-bg transition-colors flex items-center justify-between ${
                    catalogCacheEnabled ? 'text-i3x-primary' : 'text-i3x-text'
                  }`}
                >
                  Cache catalog for fast reconnects
                  {catalogCacheEnabled && <CheckIcon size={13} />}
                </button>
                <button
                  onClick={() => { void clearCatalogCache(); setShowSettingsMenu(false) }}
                  title="Delete the catalogs stored on this device for fast reconnects"
                  className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                >
                  Clear cached catalogs
                </button>
                <div className="border-t border-i3x-border my-1" />
                <button
                  onClick={() => setPerfTraceEnabled(!perfTraceEnabled)}
                  title="Logs every frame that blocks the UI for 50 ms or more to the developer console, with the scripts, computations and React renders behind it. __i3xPerf.report() summarises them."
                  className={`w-full text-left px-3 py-2 text-xs hover:bg-i3x-bg transition-colors flex items-center justify-between ${
                    perfTraceEnabled ? 'text-i3x-primary' : 'text-i3x-text'
                  }`}
                >
                  Trace render performance
                  {perfTraceEnabled && <CheckIcon size={13} />}
                </button>
                {/* ACS: hosted, the logo that opens About is hidden, so About is here. */}
                {acsHost && (
                  <>
                    <div className="border-t border-i3x-border my-1" />
                    <button
                      onClick={() => { setShowAbout(true); setShowSettingsMenu(false) }}
                      title="Version, licence and credits"
                      className="w-full text-left px-3 py-2 text-xs text-i3x-text hover:bg-i3x-bg transition-colors"
                    >
                      About i3X Explorer
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        {/* ACS: hosted, the Manager UI's own theme toggle is used instead;
            this one would just be a second, disconnected control. */}
        {!acsHost && <button
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="w-7 h-7 flex items-center justify-center rounded text-i3x-text-muted hover:text-i3x-text hover:bg-i3x-bg transition-colors motion-reduce:transition-none"
        >
          {/* The icon names the theme you'd switch *to*, matching the tooltip. */}
          {theme === 'dark' ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <line x1="12" y1="1" x2="12" y2="3" />
              <line x1="12" y1="21" x2="12" y2="23" />
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
              <line x1="1" y1="12" x2="3" y2="12" />
              <line x1="21" y1="12" x2="23" y2="12" />
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>}
      </div>

      {/* Never hide this: a failed connect has no other visible feedback in the
          toolbar now that the status readouts live in the bottom bar. */}
      {error && (
        <span className="text-xs text-i3x-error truncate max-w-[8rem] lg:max-w-xs flex-shrink-0" title={error}>
          {error}
        </span>
      )}

      {redirectNotice && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-i3x-surface rounded-lg shadow-xl w-full max-w-md border border-i3x-border">
            <div className="px-4 py-3 border-b border-i3x-border flex items-center gap-2">
              <RedirectIcon size={17} className="text-i3x-warning" />
              <h2 className="text-sm font-semibold text-i3x-text">Server Redirected</h2>
            </div>
            <div className="p-4 space-y-3 text-sm text-i3x-text">
              <p>
                The server at <span className="font-mono break-all">{redirectNotice.from}</span> redirected
                this connection to <span className="font-mono break-all">{redirectNotice.to}</span>.
              </p>
              <p>
                The server URL has been updated to the new address, and any saved
                credentials were carried over. Future connections will use it directly.
              </p>
            </div>
            <div className="px-4 py-3 border-t border-i3x-border flex justify-end">
              <button
                onClick={() => setRedirectNotice(null)}
                className="px-4 py-1.5 text-sm bg-i3x-primary text-white rounded transition-colors hover:bg-i3x-primary/80"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}

      {showSearch && <SearchModal initialQuery={searchQuery} onClose={closeSearch} />}

      {unsupportedServer !== null && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-i3x-surface rounded-lg shadow-xl w-full max-w-md border border-i3x-border">
            <div className="px-4 py-3 border-b border-i3x-border flex items-center gap-2">
              <BlockedIcon size={17} className="text-i3x-error" />
              <h2 className="text-sm font-semibold text-i3x-text">Unsupported API Version</h2>
            </div>
            <div className="p-4 space-y-3 text-sm text-i3x-text">
              <p>This server does not implement i3X <strong>1.0</strong> (found: <span className="font-mono font-semibold text-i3x-error">{unsupportedServer}</span>).</p>
              <p>i3X Explorer supports i3X 1.0 servers only. Please upgrade your server to the 1.0 spec before connecting.</p>
              <p>
                Find migration details at{' '}
                <a
                  href="https://www.i3x.dev"
                  target="_blank"
                  rel="noreferrer"
                  className="text-i3x-primary underline hover:text-i3x-primary/80"
                >
                  www.i3x.dev
                </a>
              </p>
            </div>
            <div className="px-4 py-3 border-t border-i3x-border flex justify-end">
              <button
                onClick={() => setUnsupportedServer(null)}
                className="px-4 py-1.5 text-sm bg-i3x-primary text-white rounded transition-colors hover:bg-i3x-primary/80"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
