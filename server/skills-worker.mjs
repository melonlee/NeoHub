import { writeSkillSnapshot } from './skills-materialize.js'
try {
  const chunks = []; let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 48 * 1024 * 1024) throw new Error('Skill materialization request exceeded limit')
    chunks.push(chunk)
  }
  const { context, snapshots } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(context?.runId)) throw new Error('Invalid skill run')
  process.stdout.write(JSON.stringify({ value: await writeSkillSnapshot(context, snapshots) }))
} catch (error) {
  process.stdout.write(JSON.stringify({ error: { code: error.code || 'SKILL_PREPARE_FAILED', message: String(error.message).slice(0, 500) } }))
  process.exitCode = 1
}
