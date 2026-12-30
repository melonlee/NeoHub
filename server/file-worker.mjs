import { prepareRunFiles, archiveArtifacts, validatePreparedUploads, validateLibraryFiles, readRunUploads } from './files.js'

try {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 96 * 1024 * 1024) throw new Error('File operation request exceeded limit')
    chunks.push(chunk)
  }
  const { operation, dataDir, session, run, uploads, libraryFiles, outputDir } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const value = operation === 'prepare'
    ? await prepareRunFiles(session, run, validatePreparedUploads(uploads), validateLibraryFiles(libraryFiles))
    : operation === 'archive'
      ? await archiveArtifacts(dataDir, run, outputDir, session.workspaceDir, session.workspaceRoot)
      : operation === 'read-uploads'
        ? await readRunUploads(session, run)
        : (() => { throw new Error('Unknown file operation') })()
  process.stdout.write(JSON.stringify({ value }))
} catch (error) {
  process.stdout.write(JSON.stringify({ error: { code: error.code || 'FILE_OPERATION_FAILED', message: String(error.message).slice(0, 500) } }))
  process.exitCode = 1
}
