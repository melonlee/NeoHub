// Desktop only: how much the local agent may do on the user's Mac before it asks
// (see server/agent/permissions.js). The choice is kept for this app and goes
// with every task sent from now on; a running task keeps the mode it started with.
export const PERMISSION_MODES = ['ask', 'auto', 'full']
export const DEFAULT_PERMISSION_MODE = 'ask'
const STORAGE_KEY = 'neohub:permission-mode'

export function readPermissionMode() {
  if (typeof window === 'undefined') return DEFAULT_PERMISSION_MODE
  try {
    const value = window.localStorage.getItem(STORAGE_KEY)
    return PERMISSION_MODES.includes(value) ? value : DEFAULT_PERMISSION_MODE
  } catch {
    return DEFAULT_PERMISSION_MODE
  }
}

export function persistPermissionMode(mode) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // Private browsing or a blocked storage area keeps the choice for this session only.
  }
}

// Why the agent stopped to ask, from the runtime's `reason` on an approval.
const REASONS = {
  command: ['运行命令前需要你确认', 'Running a command needs your approval'],
  network: ['访问互联网前需要你确认', 'Going online needs your approval'],
  'outside-write': ['修改工作台以外的文件', 'Changes a file outside the workspace'],
  privilege: ['需要管理员权限', 'Uses administrator rights'],
  script: ['下载并直接运行脚本', 'Downloads and runs a script'],
  delete: ['会删除文件', 'Deletes files'],
  git: ['改写或推送 Git 历史', 'Rewrites or pushes Git history'],
  remote: ['连接远程主机或发布内容', 'Connects to a remote host or publishes'],
  install: ['安装或卸载软件', 'Installs or removes software'],
  process: ['会结束正在运行的程序', 'Stops running programs'],
  system: ['修改系统设置或磁盘', 'Changes system settings or disks'],
}

export const approvalReason = (reason, zh) => REASONS[reason]?.[zh ? 0 : 1] || ''
