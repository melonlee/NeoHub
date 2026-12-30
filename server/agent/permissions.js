// Desktop permission modes, after Codex: how much the agent may do on the user's Mac before it asks.
//   ask   commands, edits outside the workspace and Internet access wait for the user's approval
//   auto  the agent acts on its own; only commands that look risky wait for approval
//   full  no sandbox and no approvals: the whole disk and any network destination
// The website's agent has none of these: it always runs in its own workspace (see ccb-runtime.js).
export const PERMISSION_MODES = ['ask', 'auto', 'full']
export const DEFAULT_PERMISSION_MODE = 'ask'
export const permissionMode = value => (PERMISSION_MODES.includes(value) ? value : DEFAULT_PERMISSION_MODE)

// A command word at the start of a shell segment: after ; & | ( ` $( or a newline, past any
// VAR=value assignments and wrappers such as `command`, `env`, `nohup`, `time` or `xargs`.
const at = word => new RegExp(`(?:^|[;&|(\`\\n]|\\$\\()\\s*(?:\\w+=\\S*\\s+)*(?:(?:command|exec|env|nohup|time|xargs(?:\\s+-\\S+)*)\\s+)*(?:${word})`)
// The rest of the same segment.
const args = '[^;&|\\n]*'

// Checked in order; the first match names the reason the user sees on the approval card.
const RISKS = [
  ['privilege', [at('(?:sudo|su|doas)\\b')]],
  ['script', [/\b(?:curl|wget)\b[^;&\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|perl|ruby)\b/, /\b(?:sh|bash|zsh|source)\s+<\(\s*(?:curl|wget)\b/, at('eval\\b')]],
  ['delete', [at(`rm\\b${args}\\s-[a-zA-Z]*[rRf]`), at(`rm\\b${args}\\s--(?:recursive|force)\\b`), at(`rm\\b${args}(?:\\s[~/]|\\*|\\.\\.)`), at('(?:shred|srm|truncate)\\b'), /\bfind\b[^;&|\n]*\s-(?:delete\b|exec(?:dir)?\s+rm\b)/]],
  ['git', [at(`git\\b${args}\\s(?:push|reset\\s+--hard|clean\\s+-[a-zA-Z]*f[a-zA-Z]*|branch\\s+-D|filter-branch|filter-repo|stash\\s+(?:drop|clear))\\b`)]],
  ['remote', [at('(?:ssh|scp|sftp|ftp|telnet|nc|ncat)\\b'), at(`rsync\\b${args}\\s\\S+:`), at('(?:npm|pnpm|yarn)\\s+publish\\b'), at('docker\\s+push\\b'), at('twine\\s+upload\\b'), at('gh\\s+(?:release|pr\\s+(?:create|merge)|repo\\s+(?:create|delete))\\b')]],
  ['install', [at('brew\\s+(?:install|uninstall|reinstall|upgrade|remove|tap|untap)\\b'), at(`(?:npm|pnpm|yarn)\\s+(?:i|install|add|uninstall|remove|rm|update|upgrade)\\b${args}\\s(?:-g|--global)\\b`), at('(?:pip3?|python3?\\s+-m\\s+pip)\\s+(?:install|uninstall)\\b'), at('(?:gem|port|mas)\\s+(?:install|uninstall)\\b'), at('softwareupdate\\b')]],
  ['process', [at('(?:kill|killall|pkill)\\b')]],
  ['system', [at('(?:dd|mkfs\\S*|newfs\\S*|diskutil|fdisk|shutdown|reboot|halt|launchctl|systemsetup|nvram|csrutil|spctl|pmset|tmutil|crontab|kextload|kextunload|osascript)\\b'), at('defaults\\s+(?:write|delete)\\b'), at('scutil\\s+--set\\b'), at(`xattr\\b${args}\\s-[a-zA-Z]*[dc]`), at(`(?:chmod|chown|chgrp)\\b${args}\\s-[a-zA-Z]*R`), at('(?:chown|chgrp)\\b'), /(?:>|\btee\s+(?:-a\s+)?)\s*\/(?:etc|usr|bin|sbin|System|Library|private\/etc)\//]],
]

/** Why a shell command needs the user's approval in auto mode, or '' when it may run on its own. */
export function commandRisk(command) {
  if (typeof command !== 'string' || !command.trim()) return ''
  for (const [reason, patterns] of RISKS) if (patterns.some(pattern => pattern.test(command))) return reason
  return ''
}
