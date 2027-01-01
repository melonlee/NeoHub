export const BRAND = Object.freeze({
  name: 'NeoHub',
  publisher: 'FantasyAI Lab',
  headline: 'Create with AI, together.',
  motto: 'Create with AI. Find your people. Keep your work.',
  description: 'An AI workspace for shared interests and a personal library of reusable work.',
  logo: '/brand/captain.png',
  mark: '/brand/captain.png',
})

export const publisherCredit = language => language === 'zh' ? `${BRAND.publisher} 出品` : `by ${BRAND.publisher}`
