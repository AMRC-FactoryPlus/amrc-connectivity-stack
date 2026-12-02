/* Applies the dark/light choice before Vue mounts, so a dark-mode choice
 * shows at first paint instead of flashing light first.
 *
 * This lives in its own file rather than inline in index.html so the
 * console can run under a Content-Security-Policy with no
 * 'unsafe-inline'; see acs-admin/.docker/nginx.conf. Loaded as a classic
 * script in <head>, so it runs before <body> renders.
 *
 * Reads the same localStorage key useUserSettingsStore.js's persist
 * strategy writes to ('usersettings'); keep this in step if that key,
 * storage, or shape ever changes.
 */
(function () {
    try {
        const raw = localStorage.getItem('usersettings')
        const theme = raw && JSON.parse(raw).theme
        const dark = theme === 'dark' ||
            (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)
        if (dark) document.documentElement.classList.add('dark')
    } catch (e) {
        /* Storage blocked or bad JSON: fall through to light. */
    }
})()
