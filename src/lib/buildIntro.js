// First-run hints for the Chat / Build switch. Kept per browser: losing them only shows a hint again.
const key = (name, userId) => `neohub.${name}.${userId}`
const read = (name, userId) => {
  // Unreadable storage counts as seen, so a blocked browser is never nagged on every visit.
  try { return localStorage.getItem(key(name, userId)) === '1' } catch { return true }
}
const mark = (name, userId) => {
  try { localStorage.setItem(key(name, userId), '1') } catch { /* the hint simply returns next visit */ }
}

/** The two modes in a few words; the sidebar switch, its intro and the top bar entry all say the same thing. */
export const MODE_COPY = {
  chat: { tagline: { zh: '聊清楚', en: 'Talk it out' }, detail: { zh: '打字提问，把问题一步步聊明白', en: 'Type to ask and work ideas out step by step' } },
  build: { tagline: { zh: '做出来', en: 'Ship it' }, detail: { zh: '说出想法，和 NeoHub 一起做出来', en: 'Say your idea and make it together with AI' } },
}

/** Accessible name for a Build entry that shows only an icon on small screens. */
export const buildLabel = zh => `Build · ${MODE_COPY.build.tagline[zh ? 'zh' : 'en']}${zh ? '：' : ' — '}${MODE_COPY.build.detail[zh ? 'zh' : 'en']}`

export const modeIntroSeen = userId => !userId || read('modeIntro', userId)
export const markModeIntroSeen = userId => { if (userId) mark('modeIntro', userId) }
export const buildTried = userId => !userId || read('buildTried', userId)
export const markBuildTried = userId => { if (userId) mark('buildTried', userId) }

/** Build voice is a Pro benefit; guests are refused by the server for another reason. */
export const buildLocked = user => Boolean(user?.email) && user.plan !== 'pro'
