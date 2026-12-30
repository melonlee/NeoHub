/** Display copy only. Selection and CCB loading continue to use skill ids. */
const LABELS = {
  'frontend-slides': { name: '幻灯演示', capability: '做带动画的网页演示文稿' },
  'builtin-frontend-slides': { name: '幻灯演示', capability: '做带动画的网页演示文稿' },
  'data-storytelling': { name: '数据叙事', capability: '把数据做成看得懂的分析报告' },
  'builtin-data-storytelling': { name: '数据叙事', capability: '把数据做成看得懂的分析报告' },
  copywriting: { name: '文案写作', capability: '写网页、活动和宣传文案' },
  'builtin-copywriting': { name: '文案写作', capability: '写网页、活动和宣传文案' },
}

export function skillDisplay(skill, language = 'zh') {
  const fallback = skill?.name || skill?.id || ''
  if (language !== 'zh') return { name: fallback, capability: '' }
  return LABELS[skill?.name] || LABELS[skill?.id] || { name: fallback, capability: '' }
}
