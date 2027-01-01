import { mysqlConfig } from './mysql/config.js'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_ALLOWED_MODELS } from './model-gateway.js'
import { DEFAULT_FREE_WEEKLY_IMAGES, DEFAULT_FREE_WEEKLY_TOKENS, DEFAULT_PRO_MONTHLY_IMAGES, DEFAULT_PRO_WEEKLY_TOKENS, MAX_WEEKLY_LIMIT } from './token-quota.js'

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function envFile(file) {
  try {
    return Object.fromEntries(readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!match) return []
      let value = match[2]
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
      else value = value.replace(/\s+#.*$/, '')
      return [[match[1], value]]
    }))
  } catch (error) { if (error.code === 'ENOENT') return {}; throw error }
}

function number(value, fallback, min, max) {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback
}

function quotaNumber(value, name, fallback) {
  if (value === undefined || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_WEEKLY_LIMIT) throw new Error(`${name} must be an integer from 0 to 1000000000000`)
  return parsed
}

export function loadConfig({ root = PROJECT_ROOT, env = process.env } = {}) {
  // Resolve aliases per layer so process overrides win even across a rename.
  const values = {}
  for (const layer of [envFile(resolve(root, '.env')), envFile(resolve(root, '.env.local')), env]) {
    Object.assign(values, layer)
    for (const [name, value] of Object.entries(layer)) {
      if (name.startsWith('NEOHUB_')) values['FANTASY_' + name.slice(7)] = value
    }
  }
  // Never send self-hosted credentials to an implicit third-party gateway.
  // Select a complete provider profile. Never pair a new key with a legacy URL or vice versa.
  const ollama = values.LLM_PROVIDER === 'ollama'
  if (ollama && !values.LLM_BASE_URL) values.LLM_BASE_URL = 'http://127.0.0.1:11434/v1'
  const llmKey = ollama ? 'ollama' : values.LLMKEY ?? values.llmkey
  const useLLM = llmKey !== undefined || values.LLM_BASE_URL !== undefined || values.LLM_MODEL !== undefined
  if (llmKey && !values.LLM_BASE_URL) throw new Error('Set LLM_BASE_URL with LLMKEY')
  if (!useLLM && values.MODEL_CROSS_KEY && !values.MODEL_CROSS_URL) throw new Error('Set MODEL_CROSS_URL with MODEL_CROSS_KEY')
  if (values.IMAGE_API_KEY && (!values.IMAGE_API_URL || !values.IMAGE_MODEL)) throw new Error('Set IMAGE_API_URL and IMAGE_MODEL with IMAGE_API_KEY')
  let manifest = {}
  try { manifest = JSON.parse(readFileSync(resolve(root, '.runtimes/ccb/manifest.json'), 'utf8')) } catch { /* setup may not have run yet */ }
  const port = number(values.PORT || values.FANTASY_API_PORT, 3001, 0, 65535)
  // A public origin switches the server from the local-only profile to the
  // reverse-proxy profile used by the 1Panel deployment.
  let publicUrl
  // A mistyped origin must stop startup: silently ignoring it would fall back
  // to the local profile with guests allowed and non-Secure cookies.
  try { publicUrl = values.FANTASY_PUBLIC_ORIGIN ? new URL(values.FANTASY_PUBLIC_ORIGIN.trim().replace(/\/+$/, '')) : undefined } catch { throw new Error(`FANTASY_PUBLIC_ORIGIN is not a valid URL: ${values.FANTASY_PUBLIC_ORIGIN}`) }
  if (publicUrl && !['http:', 'https:'].includes(publicUrl.protocol)) throw new Error('FANTASY_PUBLIC_ORIGIN must start with http:// or https://')
  const extraHosts = String(values.FANTASY_ALLOWED_HOSTS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  const localOrigins = ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://localhost:4173']
  return {
    root,
    host: values.FANTASY_HOST || '127.0.0.1',
    port,
    publicOrigin: publicUrl?.origin || '',
    allowedOrigins: [...localOrigins, ...(publicUrl ? [publicUrl.origin] : [])],
    allowedHosts: [...(publicUrl ? [publicUrl.hostname.toLowerCase()] : []), ...extraHosts],
    // Only enable when a trusted reverse proxy (OpenResty/Nginx) rewrites
    // X-Forwarded-For; otherwise a client could forge its own rate-limit key.
    trustProxy: values.FANTASY_TRUST_PROXY === '1',
    auth: {
      secureCookies: values.FANTASY_SECURE_COOKIES === '1' || (values.FANTASY_SECURE_COOKIES !== '0' && publicUrl?.protocol === 'https:'),
      // Anonymous sessions create a stored identity, so a public deployment
      // requires an account unless it is explicitly opted back in.
      allowGuests: values.FANTASY_ALLOW_GUESTS ? values.FANTASY_ALLOW_GUESTS === '1' : !publicUrl,
      // Reserve old operator addresses but never grant a role on email alone.
      reservedEmails: String(values.FANTASY_ADMIN_EMAILS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean),
    },
    intelligence: {
      base: values.NEOHUB_EMBEDDING_BASE_URL || '',
      key: values.NEOHUB_EMBEDDING_KEY || '',
      model: values.NEOHUB_EMBEDDING_MODEL || '',
      chat: (useLLM ? values.LLM_MODEL : values.MODEL_CROSS_MODEL) || '',
      chatBase: (useLLM ? values.LLM_BASE_URL : values.MODEL_CROSS_URL) || '',
    },
    mysql: mysqlConfig(values, root),
    dataDir: resolve(root, values.FANTASY_DATA_DIR || '.neohub'),
    model: {
      apiKey: (useLLM ? llmKey : values.MODEL_CROSS_KEY) || '',
      baseUrl: (useLLM ? values.LLM_BASE_URL : values.MODEL_CROSS_URL) || '',
      model: (useLLM ? values.LLM_MODEL : values.MODEL_CROSS_MODEL) || '',
      // Comma-separated model ids offered to users; `*` offers the full upstream catalog.
      allowedModels: (ollama && !values.FANTASY_MODELS?.trim()) || values.FANTASY_MODELS?.trim() === '*' ? null
        : values.FANTASY_MODELS?.trim() ? values.FANTASY_MODELS.split(',').map(id => id.trim()).filter(Boolean) : DEFAULT_ALLOWED_MODELS,
      timeoutMs: number(values.MODEL_CROSS_TIMEOUT_MS, 120_000, 1000, 600_000),
      reasoningEffort: ['low', 'medium', 'high'].includes(values.MODEL_CROSS_REASONING_EFFORT) ? values.MODEL_CROSS_REASONING_EFFORT : undefined,
      apiFormat: !ollama && (values.LLM_API_FORMAT || values.MODEL_CROSS_API_FORMAT) === 'responses' ? 'responses' : 'chat-completions',
    },
    runtime: {
      command: values.FANTASY_CCB_COMMAND || manifest.command || '',
      args: manifest.args || [],
      runtimeReadPaths: manifest.runtimeReadPaths || manifest.readPaths || [],
      sandboxMode: 'auto',
      maxTurns: number(values.FANTASY_MAX_TURNS, 16, 1, 100),
      timeoutMs: number(values.FANTASY_RUN_TIMEOUT_MS, 1_800_000, 1000, 3_600_000),
      idleTimeoutMs: number(values.FANTASY_RUN_IDLE_TIMEOUT_MS, 300_000, 1000, 3_600_000),
    },
    maxConcurrentRuns: number(values.FANTASY_MAX_CONCURRENT_RUNS, 4, 1, 16),
    maxConcurrentRunsPerUser: number(values.FANTASY_MAX_CONCURRENT_RUNS_PER_USER, 1, 1, 16),
    maxModelCalls: number(values.FANTASY_MAX_MODEL_CALLS, 48, 1, 256),
    maxTokens: number(values.FANTASY_MAX_TOKENS, 200_000, 1024, 2_000_000),
    // The agent's context window, shown as "context used" in the composer.
    contextWindow: number(values.FANTASY_CONTEXT_WINDOW, 200_000, 8_000, 2_000_000),
    maxOutputTokens: number(values.FANTASY_MAX_OUTPUT_TOKENS, 8192, 256, 32768),
    // Example interest groups (server/lab-group-seeds.js) are written once on first start; set 1 to opt in.
    labGroupSeeds: values.FANTASY_LAB_GROUP_SEEDS === '1',
    // Lab mode voice: Doubao Seeduplex full-duplex speech. Without a key the
    // workspace hides nothing, but the voice socket answers 503.
    voice: {
      apiKey: values.SEEDUPLEX_API_KEY || '',
      url: values.SEEDUPLEX_URL || 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue',
      voice: values.SEEDUPLEX_VOICE || 'zh_female_vv_jupiter_bigtts',
      maxSessionMs: number(values.SEEDUPLEX_MAX_SESSION_MS, 20 * 60_000, 60_000, 3_600_000),
    },
    // Drawing (server/image-gen.js): an OpenAI-compatible Images API. Without a key
    // the 画图 switch stays visible but each request answers 503.
    image: {
      apiKey: values.IMAGE_API_KEY || '',
      baseUrl: values.IMAGE_API_URL || '',
      model: values.IMAGE_MODEL || '',
      editModel: values.IMAGE_EDIT_MODEL || values.IMAGE_MODEL || '',
      // Generation is synchronous upstream and high quality at 2K can take minutes.
      timeoutMs: number(values.IMAGE_TIMEOUT_MS, 360_000, 10_000, 900_000),
      // Local development behind a proxy, e.g. http://127.0.0.1:7897. Leave unset on servers.
      proxy: values.IMAGE_PROXY || '',
    },
    quota: {
      proWeeklyTokens: quotaNumber(values.FANTASY_PRO_WEEKLY_TOKENS, 'FANTASY_PRO_WEEKLY_TOKENS', DEFAULT_PRO_WEEKLY_TOKENS),
      freeWeeklyTokens: quotaNumber(values.FANTASY_FREE_WEEKLY_TOKENS, 'FANTASY_FREE_WEEKLY_TOKENS', DEFAULT_FREE_WEEKLY_TOKENS),
      proWeeklyVoiceTokens: number(values.FANTASY_PRO_WEEKLY_VOICE_TOKENS, 20_000, 0, Number.MAX_SAFE_INTEGER),
      freeWeeklyImages: number(values.FANTASY_FREE_WEEKLY_IMAGES, DEFAULT_FREE_WEEKLY_IMAGES, 0, 100_000),
      proMonthlyImages: number(values.FANTASY_PRO_MONTHLY_IMAGES, DEFAULT_PRO_MONTHLY_IMAGES, 0, 100_000),
    },
  }
}
