import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApplication } from '../../server/app.js'
import { loadConfig } from '../../server/config.js'
import { createLocalIdentity } from '../../server/identity.js'
import { createGalleryRuntime } from './runtime.js'

const provider = {
  models:async () => ({ data:[{ id:'Demo' }], defaultModel:'Demo' }),
  resolveModel:async () => 'Demo',
  async completion({ messages }) {
    const prompt = messages.at(-1).content
    const citation = prompt.match(/\[(\d+)\]《参展指南/)?.[1]
    const answer = /Summarize only decisions/.test(messages[0].content)
      ? JSON.stringify([{ kind:'decision',source:1,text:'按参展指南准备展页。Follow the exhibition guidelines.' }])
      : '先展示画作，再展示署名和一句故事。允许使用笔名。Show the artwork, credit and a one-line story. Pen names are welcome.' + (citation ? ' [' + citation + ']' : '')
    return Response.json({ choices:[{ message:{ content:answer } }], usage:{ total_tokens:0 } })
  },
}

export async function startDemo() {
  const temp = await mkdtemp(join(tmpdir(),'neohub-demo-'))
  // Read neither the operator's .env files nor their live data directory.
  const config = loadConfig({ root:temp, env:{ FANTASY_ALLOW_GUESTS:'0' } })
  config.root = fileURLToPath(new URL('../../',import.meta.url))
  config.demo = true
  const email = 'mia@example.test', password = randomUUID()
  let app
  const close = async () => {
    try { await app?.close() } finally { await rm(temp, { recursive:true, force:true }) }
  }
  try {
    const identity = await createLocalIdentity(config.dataDir,config.auth)
    try { await identity.bootstrapAdmin(email,password) } finally { await identity.close() }
    const image = async () => ({ bytes:await readFile(new URL('train.jpg', import.meta.url)),usage:{} })
    app = await createApplication(config, {
      provider, runtime:createGalleryRuntime(), imageProvider:{ configured:true, generate:image, edit:image },
      linkSnapshot:async () => { throw new Error('Demo has no external link fetcher') },
    })
    const url = await app.listen(0)
    async function post(path, body, cookie, method='POST') {
      const r = await fetch(url + '/api/' + path, { method, headers:{ 'Content-Type':'application/json', ...(cookie ? { cookie } : {}) }, body:JSON.stringify(body) })
      const data = await r.json()
      if (!r.ok) throw new Error(path + ': ' + data.error.message)
      return { ...data, cookie:r.headers.get('set-cookie')?.split(';')[0] }
    }
    const { cookie } = await post('auth/login',{ email,password })
    const { group } = await post('groups',{ slug:'starlight', name:'星光画廊', description:'和 Nova 一起办线上画展。Build a gallery with Nova.', field:'making', tags:['绘画','Gallery'],visibility:'public',agentName:'Nova',agentInstructions:'Use the gallery guidelines.' },cookie)
    await post('admin/lab-groups/' + group.id, { action:'approve' }, cookie, 'PATCH')
    const { invites } = await post('admin/invites',{ count:1,plan:'pro' },cookie)
    const lin = await post('auth/register',{ email:'lin@example.test',password:randomUUID(),displayName:'Lin',inviteCode:invites[0].code })
    await post('groups/starlight/members', {}, lin.cookie)
    await post('groups/starlight/resources', { kind:'note',title:'参展指南 · Gallery guidelines',body:'点击星星显示画作、署名和一句故事，可以使用笔名。Click a star for the artwork, credit and story. Pen names are welcome.' },cookie)
    await post('groups/starlight/messages',{ body:'按参展指南做第一版吧。试试问 @ Nova 点击星星后展示什么？ Ask Nova about the gallery guidelines.' },lin.cookie)
    return { url,email,password,close,temp }
  } catch (error) { await close(); throw error }
}
