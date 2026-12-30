// The few native abilities the app's pages get on the desktop: the library's
// file and folder pickers, showing a file in Finder, Quick Look, opening a
// document in its own app, exporting a document as PDF or Word. Sandboxed preloads are CommonJS and may only
// reach Electron's renderer modules.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('fantasyDesktop', {
  /** 'file' | 'folder' → the absolute paths picked, or [] when cancelled. */
  pickLibraryPaths: kind => ipcRenderer.invoke('library:pick', kind === 'folder' ? 'folder' : 'file'),
  revealPath: path => ipcRenderer.invoke('library:reveal', String(path || '')),
  /** Shows a file in macOS Quick Look; resolves false when it is not a file. */
  quickLook: path => ipcRenderer.invoke('file:quicklook', String(path || '')),
  /** Opens a document or media file in its default app; resolves false when it could not. */
  openPath: path => ipcRenderer.invoke('file:open', String(path || '')),
  /** { format: 'pdf', html } or { format: 'docx', data } → { path } once saved, or { canceled: true }. */
  exportDocument: input => ipcRenderer.invoke('document:export', input),
})
