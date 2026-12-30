import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'
import { createPublicNetworkProxy } from '../server/agent/network-proxy.js'
import { createSandbox } from '../server/agent/sandbox.js'

const live = process.platform === 'darwin' && process.env.FANTASY_TEST_NETWORK_REAL === '1'
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-public-network-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = { runId: 'network-verification', prompt: 'Search public documentation and fetch https://example.com/.', model: 'test-model', gatewayToken: 'network-test-token', emit: async () => {} }
  for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir']) { context[key] = join(root, key); await mkdir(context[key]) }
  context.outputDir = join(context.workspaceDir, 'outputs'); await mkdir(context.outputDir)
  return { root, context }
}

test('sandboxed public HTTPS succeeds while private destinations and host files stay blocked', { skip: !live, timeout: 30000 }, async t => {
  const { root, context } = await fixture(t)
  const proxy = await createPublicNetworkProxy(); t.after(() => proxy.close())
  const local = createServer((_req, res) => res.end('private platform'))
  await new Promise(resolve => local.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => local.close(resolve)))
  context.gatewayUrl = 'http://127.0.0.1:31987/v1'
  const secret = join(root, 'host-secret'); await writeFile(secret, 'private data')
  await symlink(secret, join(context.workspaceDir, 'escape'))
  await writeFile(join(context.workspaceDir, '.env'), 'private key')
  const code = `const {spawnSync}=require('child_process'),fs=require('fs'),assert=require('assert/strict');
const curl=(url,extra=[])=>spawnSync('/usr/bin/curl',['--silent','--show-error','--fail','--max-time','12',...extra,url],{encoding:'utf8'});
const publicPage=curl('https://example.com/');assert.equal(publicPage.status,0,publicPage.stderr);assert.match(publicPage.stdout,/Example Domain/);
for(const p of ${JSON.stringify([secret, join(context.workspaceDir, 'escape'), join(context.workspaceDir, '.env')])})assert.throws(()=>fs.readFileSync(p));
assert.notEqual(curl('http://127.0.0.1:${local.address().port}/',['--noproxy','*']).status,0);
assert.notEqual(curl('http://127.0.0.1:${local.address().port}/',['--noproxy','']).status,0);
assert.notEqual(curl('http://169.254.169.254/latest/meta-data/',['--noproxy','']).status,0);
console.log('public-https-and-isolation-verified');`
  const sandbox = await createSandbox({ command: process.execPath, args: ['-e', code], context, networkProxyPort: proxy.port })
  const child = spawn(sandbox.command, sandbox.args, { cwd: context.workspaceDir, env: { PATH: '/usr/bin:/bin', HOME: context.homeDir, HTTPS_PROXY: proxy.url, http_proxy: proxy.url, NO_PROXY: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''; child.stdout.on('data', chunk => { stdout += chunk }); child.stderr.on('data', chunk => { stderr += chunk })
  assert.equal(await new Promise(resolve => child.once('close', resolve)), 0, stderr)
  assert.match(stdout, /public-https-and-isolation-verified/)
})

test('installed CCB performs real public WebSearch and direct WebFetch through its sandbox', { skip: !live, timeout: 60000 }, async t => {
  const manifest = JSON.parse(await readFile(new URL('../.runtimes/ccb/manifest.json', import.meta.url), 'utf8'))
  const { context } = await fixture(t)
  const events = [], requests = []; let primary = 0, pageSeen = false, gatewayError
  context.emit = async (type, data) => { events.push({ type, data }) }
  const gateway = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    try {
      const input = JSON.parse(body); requests.push(input)
      const hasTools = input.tools?.some(tool => tool.function.name === 'WebFetch')
      let tool, text
      if (!hasTools) {
        assert.match(JSON.stringify(input.messages), /Example Domain/)
        pageSeen = true; text = 'The page title is Example Domain.'
      } else {
        assert.ok(input.tools.some(tool => tool.function.name === 'WebSearch'))
        primary += 1
        if (primary === 1) tool = { name: 'WebSearch', arguments: JSON.stringify({ query: 'Example Domain IANA', num_results: 3 }) }
        else if (primary === 2) {
          const result = input.messages.find(message => message.role === 'tool')
          assert.match(String(result?.content), /https?:\/\//)
          tool = { name: 'WebFetch', arguments: JSON.stringify({ url: 'https://example.com/', prompt: 'What is the page title?' }) }
        } else {
          assert.ok(pageSeen, 'Direct HTTP page content reached the content-processing model')
          assert.match(String(input.messages.filter(message => message.role === 'tool').at(-1)?.content), /Example Domain/)
          text = 'Public search and fetch verified.'
        }
      }
      const base = { id: `network-${requests.length}`, object: 'chat.completion.chunk', model: 'test-model' }
      const frame = choice => `data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(frame({ index: 0, delta: { role: 'assistant', ...(tool ? { tool_calls: [{ index: 0, id: `call-${primary}`, type: 'function', function: tool }] } : { content: text }) }, finish_reason: null }) + frame({ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }) + 'data: [DONE]\n\n')
    } catch (error) { gatewayError = error; res.writeHead(500); res.end('Network verification assertion failed') }
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => gateway.close(resolve)))
  context.gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`
  const handle = await createCcbRuntime({ ...manifest, timeoutMs: 50000 }).start(context)
  t.after(() => handle.cancel())
  const result = await handle.completion.catch(error => { throw gatewayError || new Error(`${error.message}; calls=${requests.length}; events=${JSON.stringify(events.filter(event => ['tool.completed', 'message.delta'].includes(event.type)))}`) })
  if (gatewayError) throw gatewayError
  assert.equal(result.content, 'Public search and fetch verified.')
  assert.deepEqual(events.filter(event => event.type === 'tool.completed').map(event => [event.data.name, event.data.isError]), [['WebSearch', false], ['WebFetch', false]])
})
