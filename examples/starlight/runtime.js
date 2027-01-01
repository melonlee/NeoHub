import { writeFile, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

// An in-process example of the runtime boundary. It never executes user input.
export function createGalleryRuntime(scenario) {
  return {
    async check() { return { available: true } },
    async start({ prompt, outputDir, emit }) {
      const controller = new AbortController()
      const { signal } = controller
      const completion = (async () => {
        await wait(120, undefined, { signal })
        if (scenario) {
          const next = /清单文件|复核清单|checklist/i.test(prompt)
          const file = next ? scenario.follow : scenario.file
          const content = 'Demo · '+file
          await emit('message.delta',{text:content})
          signal.throwIfAborted()
          await writeFile(join(outputDir,file),next ? scenario.followContent : scenario.content,{signal})
          return {content,sessionId:randomUUID()}
        }
        const draft = /征稿|open call|markdown|\.md\b/i.test(prompt)
        const filename = draft ? 'next-open-call.md' : 'starlight-gallery.html'
        const content = 'Demo · ' + filename + ' — ' + (draft ? '下一期征稿启事 / Next open call' : '星光画廊 / Starlight Gallery')
        const train = await readFile(new URL('train.jpg', import.meta.url), { signal })
        const file = draft ? '# 夜航 · Night journeys\n\n请投一幅画，附上署名与一句故事，可以使用笔名。\n\nSubmit one image, an artist credit and a one-line story. Pen names are welcome.\n'
          : `<!doctype html><meta charset="utf-8"><style>body{background:#101833;color:#fff3d4;margin:7%;font:16px/1.5 system-ui}img{width:100%}summary{color:#ffd332;cursor:pointer}</style>
            <h1>星光画廊 · Starlight Gallery</h1><details open><summary>★ 深夜列车 · Last Train to Orbit</summary>
            <img alt="Train" src="data:image/jpeg;base64,${train.toString('base64')}"><p>Mia · 末班车载着一座小镇的梦。The train carries a town’s dreams.</p></details>`
        await emit('message.delta', { text:content })
        signal.throwIfAborted()
        await writeFile(join(outputDir, filename), file, { signal })
        return { content, sessionId:randomUUID() }
      })()
      return { completion, async cancel() { controller.abort() } }
    },
  }
}
