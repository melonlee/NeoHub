import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { httpError, json, readJson } from './http.js'
import { secureDirectory } from './files.js'
import { runSkillMaterialization } from './skills-materialize.js'

const MAX_FILES = 100
const MAX_FILE = 2 * 1024 * 1024
const MAX_TOTAL = 8 * 1024 * 1024
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const ID = /^[a-zA-Z0-9_-]{1,128}$/
const fail = (code, message, status = 400) => { throw httpError(status, code, message) }

function checkedPath(value) {
  if (typeof value !== 'string' || !value || value.length > 300 || /[\\\x00-\x1f\x7f:]/.test(value) || value.startsWith('/')) fail('INVALID_SKILL_PATH', '技能文件路径无效。')
  const parts = value.normalize('NFC').split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part.startsWith('.')) || parts.length > 8) fail('INVALID_SKILL_PATH', '技能文件不能包含隐藏目录或路径跳转。')
  return parts.join('/')
}
function decode(value, limit = MAX_TOTAL) {
  if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail('INVALID_SKILL_CONTENT', '技能文件编码或大小无效。')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > limit) fail('SKILL_TOO_LARGE', '技能文件过大。', 413)
  return bytes
}

// Parse ZIP central entries before inflating. No archive paths are ever handed
// to an extraction utility, and zlib enforces a hard output bound per entry.
export function readSkillZip(bytes) {
  if (bytes.length > MAX_TOTAL) fail('SKILL_TOO_LARGE', '技能压缩包不能超过 8 MB。', 413)
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break }
  }
  if (end < 0) fail('INVALID_SKILL_ZIP', '无法读取 ZIP 压缩包。')
  const count = bytes.readUInt16LE(end + 10), centralSize = bytes.readUInt32LE(end + 12), central = bytes.readUInt32LE(end + 16)
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || count !== bytes.readUInt16LE(end + 8) || count > 250 || central + centralSize !== end) fail('INVALID_SKILL_ZIP', '不支持分卷、ZIP64 或超过文件数量限制的压缩包。')
  const entries = [], names = new Set()
  let offset = central, total = 0
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) fail('INVALID_SKILL_ZIP', 'ZIP 目录损坏。')
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10)
    const compressed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24)
    const nameLength = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32)
    const mode = bytes.readUInt32LE(offset + 38) >>> 16, local = bytes.readUInt32LE(offset + 42)
    if (offset + 46 + nameLength + extra + comment > end) fail('INVALID_SKILL_ZIP', 'ZIP 文件目录损坏。')
    const rawName = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    offset += 46 + nameLength + extra + comment
    if (flags & 1 || ![0, 8].includes(method) || (mode & 0xf000) === 0xa000 || ((mode & 0xf000) && ![0x4000, 0x8000].includes(mode & 0xf000))) fail('INVALID_SKILL_ZIP', '技能 ZIP 不能包含加密文件、符号链接或特殊文件。')
    if (rawName.startsWith('__MACOSX/') || rawName.split('/').pop() === '.DS_Store') continue
    const directory = rawName.endsWith('/')
    const name = checkedPath(directory ? rawName.slice(0, -1) : rawName)
    if (directory) continue
    if (names.has(name.toLowerCase())) fail('INVALID_SKILL_ZIP', 'ZIP 内含重复文件名。')
    names.add(name.toLowerCase()); total += size
    if (size > MAX_FILE || total > MAX_TOTAL || entries.length >= MAX_FILES) fail('SKILL_TOO_LARGE', '技能最多 100 个文件、共 8 MB，单文件不超过 2 MB。', 413)
    if (local + 30 > central || bytes.readUInt32LE(local) !== 0x04034b50) fail('INVALID_SKILL_ZIP', 'ZIP 文件头损坏。')
    const localNameLength = bytes.readUInt16LE(local + 26), start = local + 30 + localNameLength + bytes.readUInt16LE(local + 28)
    if (start + compressed > central || bytes.readUInt16LE(local + 8) !== method || bytes.readUInt16LE(local + 6) !== flags || !bytes.subarray(local + 30, local + 30 + localNameLength).equals(Buffer.from(rawName))) fail('INVALID_SKILL_ZIP', 'ZIP 文件头与目录不一致。')
    let content
    try { content = method === 0 ? Buffer.from(bytes.subarray(start, start + compressed)) : inflateRawSync(bytes.subarray(start, start + compressed), { maxOutputLength: Math.max(1, Math.min(size, MAX_FILE)) }) }
    catch { fail('INVALID_SKILL_ZIP', 'ZIP 文件无法解压或超过声明的大小。') }
    if (content.length !== size) fail('INVALID_SKILL_ZIP', 'ZIP 文件大小不一致。')
    entries.push({ path: name, content })
  }
  if (offset !== end) fail('INVALID_SKILL_ZIP', 'ZIP 目录长度不一致。')
  return entries
}

function scalar(value) {
  const trimmed = value.trim()
  if (trimmed.startsWith('"')) { try { return JSON.parse(trimmed) } catch { fail('INVALID_SKILL', 'SKILL.md 的 YAML 字符串无效。') } }
  if (trimmed.startsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'")
  return trimmed.replace(/\s+#.*$/, '')
}
export function parseSkillMarkdown(content) {
  let source
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(content).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') } catch { fail('INVALID_SKILL', 'SKILL.md 必须是 UTF-8 文本。') }
  const match = source.match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/)
  if (!match) fail('INVALID_SKILL', 'SKILL.md 需要 YAML 头部，包含 name 和 description。')
  const fields = {}, lines = match[1].split('\n')
  for (let index = 0; index < lines.length; index++) {
    const field = lines[index].match(/^([a-zA-Z][\w-]*):\s*(.*)$/)
    if (!field) continue
    const key = field[1]
    if (Object.hasOwn(fields, key)) fail('INVALID_SKILL', `SKILL.md 包含重复字段：${key}`)
    let value = field[2]
    if (/^[>|][+-]?$/.test(value)) {
      const block = []
      while (index + 1 < lines.length && /^(?:\s+|$)/.test(lines[index + 1])) block.push(lines[++index].trim())
      value = block.join(value.startsWith('>') ? ' ' : '\n')
    } else value = scalar(value)
    fields[key] = value
  }
  if (typeof fields.name !== 'string' || !NAME.test(fields.name)) fail('INVALID_SKILL', '技能 name 需为 1–64 位小写字母、数字或连字符。')
  if (typeof fields.description !== 'string' || !fields.description.trim() || fields.description.length > 2048) fail('INVALID_SKILL', '技能 description 不能为空，最多 2048 字符。')
  const body = match[2]
  if (!body.trim()) fail('INVALID_SKILL', 'SKILL.md 需要技能指令正文。')
  if (/!`|^\s*```!/m.test(body)) fail('SKILL_INLINE_SHELL', '技能包含自动执行的 Shell 预处理。请改为指示 Agent 调用 Bash，以保留执行审批。')
  const ignored = Object.keys(fields).filter(key => !['name', 'description', 'argument-hint', 'license', 'metadata', 'compatibility'].includes(key))
  const warnings = ignored.length ? [`运行时忽略以下配置并保持平台模型、工具与审批策略：${ignored.join('、')}`] : []
  const header = ['---', `name: ${JSON.stringify(fields.name)}`, `description: ${JSON.stringify(fields.description)}`]
  if (typeof fields['argument-hint'] === 'string') header.push(`argument-hint: ${JSON.stringify(fields['argument-hint'].slice(0, 300))}`)
  header.push('---', body)
  return { name: fields.name, description: fields.description.trim(), warnings, runtimeContent: Buffer.from(header.join('\n')) }
}

export function validateSkillInstall(input) {
  let files
  if (input?.archive) files = readSkillZip(decode(input.archive.contentBase64))
  else {
    if (!Array.isArray(input?.files) || !input.files.length || input.files.length > MAX_FILES) fail('INVALID_SKILL_FILES', '请选择 SKILL.md、技能目录或 ZIP 压缩包。')
    files = input.files.filter(file => file?.path?.split('/').pop() !== '.DS_Store').map(file => ({ path: checkedPath(file.path), content: decode(file.contentBase64, MAX_FILE) }))
  }
  const manifests = files.filter(file => path.posix.basename(file.path) === 'SKILL.md')
  if (manifests.length !== 1) fail('INVALID_SKILL', '每次安装的技能目录需包含且仅包含一个 SKILL.md。')
  const prefix = path.posix.dirname(manifests[0].path)
  const base = prefix === '.' ? '' : prefix + '/'
  const names = new Set(); let size = 0
  files = files.map(file => {
    if (!file.path.startsWith(base)) fail('INVALID_SKILL_PATH', '所有技能资源应放在 SKILL.md 所在目录中。')
    const name = checkedPath(file.path.slice(base.length))
    if (names.has(name.toLowerCase())) fail('INVALID_SKILL_PATH', '技能中存在重复文件名。')
    names.add(name.toLowerCase()); size += file.content.length
    if (size > MAX_TOTAL) fail('SKILL_TOO_LARGE', '技能文件总大小不能超过 8 MB。', 413)
    return { path: name, content: file.content }
  })
  const parsed = parseSkillMarkdown(manifests[0].content)
  return { ...parsed, files, fileCount: files.length, size }
}

function publicSkill(skill) {
  const { id, name, description, enabled, installedAt, updatedAt, fileCount, size, warnings } = skill
  return {
    id, name, description, enabled, installedAt, updatedAt, fileCount, size, warnings,
    builtin: Boolean(skill.builtin),
    ...(skill.source ? { source: skill.source } : {}),
    ...(skill.sourceUrl ? { sourceUrl: skill.sourceUrl } : {}),
    ...(skill.sourceCommit ? { sourceCommit: skill.sourceCommit } : {}),
    ...(skill.license ? { license: skill.license } : {}),
  }
}

export async function createSkillService(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const queues = new Map()
  const builtinRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../resources/builtin-skills')
  let builtinCatalog
  try {
    const manifest = JSON.parse(await readFile(path.join(builtinRoot, 'manifest.json'), 'utf8'))
    if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.skills)) throw new Error('Invalid builtin skill manifest')
    builtinCatalog = await Promise.all(manifest.skills.map(async item => {
      if (!item || !ID.test(item.id) || !NAME.test(item.name) || !Array.isArray(item.files) || !item.files.length) throw new Error('Invalid builtin skill manifest entry')
      const files = await Promise.all(item.files.map(async file => {
        const filePath = checkedPath(file.path)
        const content = await readFile(path.join(builtinRoot, item.name, filePath))
        if (Number.isSafeInteger(file.bytes) && content.length !== file.bytes) throw new Error(`Builtin skill size mismatch: ${item.name}/${filePath}`)
        if (typeof file.sha256 === 'string' && createHash('sha256').update(content).digest('hex') !== file.sha256) throw new Error(`Builtin skill checksum mismatch: ${item.name}/${filePath}`)
        return { path: filePath, contentBase64: content.toString('base64') }
      }))
      const validated = validateSkillInstall({ files })
      return {
        ...validated,
        id: item.id,
        builtin: true,
        source: item.source,
        sourceUrl: item.sourceUrl,
        sourceCommit: item.sourceCommit,
        license: item.license,
        enabled: true,
        installedAt: null,
        updatedAt: null,
        files,
      }
    }))
  } catch (error) {
    error.message = `内置技能目录无效：${error.message}`
    throw error
  }
  const userRoot = async userId => {
    if (!ID.test(userId)) fail('INVALID_USER', '用户身份无效。')
    return secureDirectory(dataDir, path.join(dataDir, 'skills', userId))
  }
  const read = async (userId, id) => {
    if (!ID.test(id)) fail('SKILL_NOT_FOUND', '未找到技能。', 404)
    const root = await userRoot(userId)
    let handle
    try { handle = await open(path.join(root, id + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW) }
    catch (error) { if (error.code === 'ENOENT') fail('SKILL_NOT_FOUND', '未找到技能。', 404); throw error }
    try {
      if (!(await handle.stat()).isFile() || (await handle.stat()).size > 12 * 1024 * 1024) fail('INVALID_SKILL', '技能存储文件无效。')
      const record = JSON.parse(await handle.readFile('utf8'))
      if (record.id !== id) fail('INVALID_SKILL', '技能存储身份无效。')
      return record
    } finally { await handle.close() }
  }
  const listInstalled = async userId => {
    const names = await readdir(await userRoot(userId))
    const records = await Promise.all(names.filter(name => /^[A-Za-z0-9_-]+\.json$/.test(name)).map(name => read(userId, name.slice(0, -5))))
    return records.sort((a, b) => b.installedAt.localeCompare(a.installedAt))
  }
  const preferencesPath = userId => path.join(dataDir, 'skills', userId, '.builtin-preferences.json')
  const readBuiltinPreferences = async userId => {
    await userRoot(userId)
    let handle
    try { handle = await open(preferencesPath(userId), constants.O_RDONLY | constants.O_NOFOLLOW) }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error }
    try {
      if (!(await handle.stat()).isFile() || (await handle.stat()).size > 64 * 1024) fail('INVALID_SKILL', '技能偏好存储文件无效。')
      const value = JSON.parse(await handle.readFile('utf8'))
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_SKILL', '技能偏好存储文件无效。')
      return Object.fromEntries(Object.entries(value).filter(([id, preference]) => builtinCatalog.some(skill => skill.id === id) && typeof preference?.enabled === 'boolean' && typeof preference.updatedAt === 'string'))
    } finally { await handle.close() }
  }
  const saveBuiltinPreferences = async (userId, preferences) => {
    const root = await userRoot(userId), temporary = path.join(root, `.${randomUUID()}.builtin.tmp`)
    try { await writeFile(temporary, JSON.stringify(preferences), { flag: 'wx', mode: 0o600 }); await rename(temporary, preferencesPath(userId)) }
    finally { await rm(temporary, { force: true }) }
  }
  const listBuiltins = async userId => {
    const preferences = await readBuiltinPreferences(userId)
    return builtinCatalog.map(skill => ({ ...skill, enabled: preferences[skill.id]?.enabled ?? true, updatedAt: preferences[skill.id]?.updatedAt ?? skill.updatedAt }))
  }
  const list = async userId => [...await listBuiltins(userId), ...await listInstalled(userId)]
  const save = async (userId, record) => {
    const root = await userRoot(userId), temporary = path.join(root, `.${randomUUID()}.tmp`)
    try { await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 }); await rename(temporary, path.join(root, record.id + '.json')) }
    finally { await rm(temporary, { force: true }) }
  }
  const mutate = (userId, task) => {
    const previous = queues.get(userId) || Promise.resolve()
    const operation = previous.catch(() => {}).then(task)
    queues.set(userId, operation)
    operation.finally(() => { if (queues.get(userId) === operation) queues.delete(userId) }).catch(() => {})
    return operation
  }
  const service = {
    async flush() { await Promise.allSettled([...queues.values()]) },
    async list(userId) { return (await list(userId)).map(publicSkill) },
    install(userId, input) { return mutate(userId, async () => {
      const validated = validateSkillInstall(input), existing = await listInstalled(userId)
      if (existing.length >= 100) fail('TOO_MANY_SKILLS', '最多安装 100 个技能。', 409)
      if (builtinCatalog.some(skill => skill.name === validated.name)) fail('SKILL_EXISTS', '此技能已作为内置技能提供。', 409)
      if (existing.some(skill => skill.name === validated.name)) fail('SKILL_EXISTS', '此技能名称已安装，请先卸载旧版本。', 409)
      const now = new Date().toISOString()
      const record = { ...validated, runtimeContent: undefined, id: randomUUID(), enabled: true, installedAt: now, updatedAt: now, files: validated.files.map(file => ({ path: file.path, contentBase64: file.content.toString('base64') })) }
      await save(userId, record)
      return publicSkill(record)
    }) },
    update(userId, id, input) { return mutate(userId, async () => {
      if (typeof input?.enabled !== 'boolean') fail('INVALID_SKILL_UPDATE', 'enabled 必须为布尔值。')
      const builtin = builtinCatalog.find(skill => skill.id === id)
      if (builtin) {
        const preferences = await readBuiltinPreferences(userId)
        preferences[id] = { enabled: input.enabled, updatedAt: new Date().toISOString() }
        await saveBuiltinPreferences(userId, preferences)
        return publicSkill({ ...builtin, ...preferences[id] })
      }
      const record = { ...await read(userId, id), enabled: input.enabled, updatedAt: new Date().toISOString() }
      await save(userId, record); return publicSkill(record)
    }) },
    remove(userId, id) { return mutate(userId, async () => {
      await userRoot(userId)
      if (builtinCatalog.some(skill => skill.id === id)) fail('BUILTIN_SKILL', '内置技能不可卸载。', 409)
      await read(userId, id); await rm(path.join(await userRoot(userId), id + '.json')); return { ok: true }
    }) },
    async resolveForRun(userId, ids = []) {
      if (!Array.isArray(ids) || ids.length > 20 || ids.some(id => typeof id !== 'string' || !ID.test(id)) || new Set(ids).size !== ids.length) fail('INVALID_SKILLS', '最多选择 20 个技能，且不能重复。')
      const records = await list(userId), selected = new Set(ids)
      for (const id of selected) {
        const record = records.find(skill => skill.id === id)
        if (!record) fail('SKILL_NOT_FOUND', '所选技能未安装在当前用户下。', 404)
        if (!record.enabled) fail('SKILL_DISABLED', '所选技能已停用，请重新启用。', 409)
      }
      return records.filter(skill => skill.enabled).map(record => {
        const parsed = validateSkillInstall({ files: record.files })
        return { ...publicSkill(record), ...parsed, requested: selected.has(record.id) }
      })
    },
    async materialize(context, snapshots = []) {
      if (!snapshots.length) return { skills: [], requestedSkills: [] }
      if (!ID.test(context.runId || context.id)) fail('INVALID_RUN', '任务身份无效。')
      const { skillsDir } = await runSkillMaterialization(dataDir, context, snapshots)
      return { skillsDir, skills: snapshots.map(skill => ({ ...publicSkill(skill), path: path.join(skillsDir, '.claude', 'skills', skill.name), requested: skill.requested })), requestedSkills: snapshots.filter(skill => skill.requested).map(skill => skill.name) }
    },
    async route(req, res, url, userId) {
      const match = url.pathname.match(/^\/api\/skills(?:\/([A-Za-z0-9_-]+))?$/)
      if (!match) return false
      const id = match[1]
      if (!id && req.method === 'GET') json(res, 200, { skills: await service.list(userId) })
      else if (!id && req.method === 'POST') json(res, 201, { skill: await service.install(userId, await readJson(req)) })
      else if (id && req.method === 'PATCH') json(res, 200, { skill: await service.update(userId, id, await readJson(req, 1024)) })
      else if (id && req.method === 'DELETE') json(res, 200, await service.remove(userId, id))
      else fail('METHOD_NOT_ALLOWED', '此技能操作不支持该请求方法。', 405)
      return true
    },
  }
  return service
}
