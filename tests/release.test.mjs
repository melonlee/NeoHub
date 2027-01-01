import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startDemo } from '../examples/starlight/demo.js'
import { cases } from '../examples/starlight/cases.js'
import { createGalleryRuntime } from '../examples/starlight/runtime.js'
import { loadConfig } from '../server/config.js'
import { loadRuntimeModule } from '../server/agent/runtime-module.js'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(),'nh-check-'))
  t.after(()=>rm(root,{force:true,recursive:true}))
  return root
}

test('model profiles isolate provider keys and environment aliases preserve layer precedence',async t=>{
  const root = await temporary(t)
  await writeFile(join(root,'.env.local'),'NEOHUB_API_PORT=3100\nNEOHUB_MODELS=demo')
  const config = loadConfig({root,env:{FANTASY_API_PORT:'3101',LLM_PROVIDER:'ollama',LLMKEY:'not-for-local'}})
  assert.equal(config.port,3101)
  assert.equal(config.model.apiKey,'ollama')
  assert.equal(config.model.baseUrl,'http://127.0.0.1:11434/v1')
  assert.deepEqual(config.model.allowedModels,['demo'])
  assert.equal(loadConfig({root,env:{LLM_API_FORMAT:'responses'}}).model.apiFormat,'responses')
})

test('an explicit trusted runtime module is checked before startup',async t=>{
  const root = await temporary(t)
  assert.equal(await loadRuntimeModule(),undefined)
  await assert.rejects(loadRuntimeModule('https://example.test/runtime.mjs'))
  await writeFile(join(root,'sample.mjs'),'export function createRuntime(){return {check:()=>true,start(){}}}')
  assert.ok((await loadRuntimeModule(join(root,'sample.mjs'))).check())
  await writeFile(join(root,'bad.mjs'),'export function createRuntime(){return {}}')
  await assert.rejects(loadRuntimeModule(join(root,'bad.mjs')))
})

test('every template ships in English and Chinese and fits the import form', async ()=>{
  const root = 'examples/templates'
  const files = (await readdir(root)).filter(f=>f.endsWith('.neohub.json'))
  assert.ok(files.length>=20)
  for (const file of files) {
    if (!file.endsWith('.en.neohub.json')) assert.ok(files.includes(file.replace('.neohub','.en.neohub')))
    const v = JSON.parse(await readFile(join(root,file),'utf8'))
    assert.equal(v.format,'neohub.group/1')
    assert.ok(v.sections.length && v.name.length <=20 && v.agentName.length<=12 && v.tags.every(tag=>tag.length<=12))
    assert.ok(v.sections.every(s=>s.title.length<=20 && Array.isArray(s.notes)))
  }
})

for (const [key,example] of Object.entries(cases)) test('local case '+key+' supports group questions and both scripted artifacts',async t=>{
  const root = await temporary(t)
  const demo = await startDemo(key)
  t.after(demo.close)
  const login = await fetch(demo.url+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body: JSON.stringify({email:demo.email,password:demo.password})})
  const headers = {cookie:login.headers.get('set-cookie').split(';')[0],'Content-Type':'application/json'}
  const url = demo.url+'/api/groups/'+key
  const {answer} = await (await fetch(url+'/messages',{method:'POST',headers,body:JSON.stringify({body:example.prompt})})).json()
  let msg
  for (let i=0;i<50;i++) {
    msg=(await (await fetch(url,{headers})).json()).messages.find(item=>item.id===answer.id)
    if (msg.status==='done') break
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  assert.ok(msg.citations.length)
  const runtime = createGalleryRuntime(example)
  for (const [prompt,file,expected] of [['create',example.file,example.content],['checklist',example.follow,example.followContent]]) {
    const run = await runtime.start({prompt,outputDir:root,emit:async()=>{}})
    await run.completion
    assert.equal(await readFile(join(root,file),'utf8'),expected)
  }
})
