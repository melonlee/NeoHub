import './projects.css'
import React,{useState} from 'react'

const templates = Object.entries(import.meta.glob('../../examples/templates/*.neohub.json',{ eager:true,import:'default' }))

export function TemplateCatalog({zh,read}) {
  const [key,setKey] = useState('')
  const [query,setQuery] = useState('')
  const entries = templates.filter(([path,v])=>path.endsWith('.en.neohub.json')!==zh &&
    [v.name,v.description,...v.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const template = entries.find(([path])=>key===path)?.[1]
  return <details className="group-flow nh-catalog">
    <summary>{zh?'浏览小组模板':'Browse group templates'} · {entries.length}</summary>
    <input className="nh-input" value={query} placeholder={zh?'搜索模板':'Find a template'} onChange={e=>setQuery(e.target.value)}/>
    <div className="group-actions" style={{flexWrap:'wrap'}}>
      {entries.map(([path,v])=><button key={path} type="button" aria-pressed={key===path}
        className={'lab-button '+(key===path?'lab-button--dark':'')} onClick={()=>setKey(path)}>{v.name}</button>)}
    </div>
    {template && <div className="group-context-card">
      <strong>{template.name} · @{template.agentName}</strong>
      <p>{template.description} {template.agentInstructions}</p>
      {template.sections.map(s=><details key={s.title}><summary>{s.title} ({s.notes.length})</summary>
        {s.notes.map(n=><p key={n.title}>{n.title} · {n.body}</p>)}</details>)}
      <div className="group-actions">
        <button type="button" className="lab-button" onClick={()=>read(new Blob([JSON.stringify(template)]))}>{zh?'使用模板（替换表单）':'Use template (replace form)'}</button>
        <a className="lab-link" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(template,null,2))} download={key.split('/').at(-1)}>{zh?'下载':'Download'}</a>
      </div>
    </div>}
  </details>
}
