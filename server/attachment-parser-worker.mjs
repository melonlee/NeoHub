import { parentPort, workerData } from 'node:worker_threads'
import { parseAttachment } from './attachment-parser.js'

try { parentPort.postMessage({ result: await parseAttachment(workerData.name, workerData.content) }) }
catch (error) { parentPort.postMessage({ error: { code: error.code || 'ATTACHMENT_PARSE_FAILED', message: String(error.message || '附件解析失败').slice(0, 500) } }) }
