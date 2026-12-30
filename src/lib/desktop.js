// Inside the NeoHub desktop app the local server marks every page with the
// website's address. The app shows only the workspace (no public site pages),
// and website links open in the browser.
const meta = typeof document !== 'undefined' ? document.querySelector('meta[name="fantasy-desktop"]') : null
export const desktopWebsite = meta?.content ? decodeURI(meta.content).replace(/\/+$/, '') : ''
export const isDesktop = Boolean(desktopWebsite)
// Shared links must open on the public site even when copied from the local Electron server.
export const websiteOrigin = () => desktopWebsite || window.location.origin
if (isDesktop) document.documentElement.classList.add('is-desktop')

// Native abilities for files on this Mac (desktop/preload.cjs). An app opened
// before an update may lack the newer ones, so each is checked on its own.
const bridge = () => (typeof window === 'undefined' ? undefined : window.fantasyDesktop)
export const canQuickLook = () => typeof bridge()?.quickLook === 'function'
/** Shows the file in macOS Quick Look. */
export const quickLook = path => bridge()?.quickLook?.(path)
export const canOpenLocal = () => typeof bridge()?.openPath === 'function'
/** Opens the file in its default app (Word, Excel, Keynote, …); resolves false when it could not. */
export const openLocalPath = path => bridge()?.openPath?.(path)
