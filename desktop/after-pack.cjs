// electron-builder afterPack hook. Renaming Electron.app and rewriting its Info.plist breaks
// Electron's own ad-hoc signature, and Apple silicon refuses to launch an app whose signature
// is broken ("is damaged"). Without a Developer ID we re-sign ad hoc, before the DMG is made;
// with one (scripts/build-desktop.mjs sets mac.identity), electron-builder signs after this hook.
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

// Finder and the Dock read the product name from these localized strings.
// Keep the same name across locales and translate the microphone prompt.
const ZH = { name: 'NeoHub', mic: 'NeoHub 需要使用麦克风，用于 Build 语音对话。' }
const EN = { name: 'NeoHub', mic: 'NeoHub uses the microphone for Build voice conversations.' }
const LOCALES = { 'zh-Hans': ZH, zh_CN: ZH, 'zh-Hant': ZH, en: EN }

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  for (const [locale, { name, mic }] of Object.entries(LOCALES)) {
    const folder = join(app, 'Contents', 'Resources', `${locale}.lproj`)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'InfoPlist.strings'), `CFBundleDisplayName = "${name}";\nCFBundleName = "${name}";\nNSMicrophoneUsageDescription = "${mic}";\n`)
  }
  if (context.packager.platformSpecificBuildOptions.identity != null) return
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
}
