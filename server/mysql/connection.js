import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads'

// A fast caller may observe the previous reply's store before its notify.
// That late notify can then wake the next call while its flag is still zero.
// Wait for the flag within one deadline. Never resend an ambiguous write.
export function waitForReply(signal, timeout) {
  const deadline = performance.now() + timeout
  while (Atomics.load(signal, 0) === 0) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) return false
    Atomics.wait(signal, 0, 0, remaining)
  }
  return true
}

// The existing stores use synchronous transactions. Keep one session on a
// dedicated worker and never split a callback across connections. Target
// low-latency, single-server deployments. No retry after an ambiguous write.
export function connectMysql(options) {
  const { port1, port2 } = new MessageChannel()
  const signal = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: { options, port: port2, signal }, transferList: [port2], execArgv: [],
  })
  let open = true, depth = 0
  function stop() {
    if (!open) return
    open = false
    port1.close()
    worker.terminate()
  }
  worker.on('error', stop)
  worker.on('exit', stop)
  worker.unref()
  function call(message, timeout = 15000) {
    if (!open) throw new Error('MySQL connection closed. Restart NeoHub.')
    Atomics.store(signal, 0, 0)
    port1.postMessage(message)
    if (!waitForReply(signal, timeout)) {
      stop()
      throw new Error('MySQL timeout. Check the server and restart NeoHub.')
    }
    const result = receiveMessageOnPort(port1)?.message
    if (!result || result.fatal) stop()
    if (!result || result.error) {
      const code = result?.error || 'MYSQL_WORKER_ERROR'
      throw Object.assign(new Error('MySQL operation failed (' + code + ')'), { code })
    }
    return result.value
  }
  try { call({}, 45000) } catch (error) { stop(); throw error }
  const control = sql => call({ sql })
  function transaction(fn) {
    const run = (...args) => {
      const savepoint = 'nh_' + depth
      control(depth ? 'SAVEPOINT ' + savepoint : 'START TRANSACTION')
      depth++
      try {
        const value = fn(...args)
        if (typeof value?.then === 'function') throw new TypeError('A transaction callback must be synchronous')
        control(depth > 1 ? 'RELEASE SAVEPOINT ' + savepoint : 'COMMIT')
        return value
      } catch (error) {
        try { control(depth > 1 ? 'ROLLBACK TO SAVEPOINT ' + savepoint : 'ROLLBACK') } catch { stop() }
        throw error
      } finally { depth-- }
    }
    run.immediate = run
    return run
  }

  function prepare(source) {
    const names = []
    const ignoreDuplicate = /INSERT OR IGNORE INTO|ON CONFLICT\([^)]+\) DO NOTHING/i.test(source)
    // Only static statements from NeoHub are compiled. Values always travel
    // separately in MySQL binary protocol parameters, including repeated names.
    // Alias the incoming columns as well as the row. Otherwise existing
    // values in expressions such as tokens + incoming.tokens are ambiguous.
    const upsert = source.match(/INSERT INTO \w+\s*\(([^)]+)\)\s*VALUES/i)
    const aliases = upsert?.[1].split(',').map(col => 'new_' + col.trim()).join(', ')
    const sql = source
      .replace(/INSERT OR IGNORE INTO/i, 'INSERT INTO')
      .replace(/ON CONFLICT\([^)]+\) DO NOTHING/i, '')
      .replace(/ON CONFLICT\([^)]+\)(?: WHERE kind = 'artifact')?\s+DO UPDATE SET/i, 'AS incoming(' + aliases + ') ON DUPLICATE KEY UPDATE')
      .replace(/excluded\./gi, 'incoming.new_')
      .replace(/\b(max|min)\((\w+),\s*incoming\./gi, (_, op, col) => (op.toLowerCase() === 'max' ? 'GREATEST' : 'LEAST') + '(' + col + ', incoming.')
      .replace(/\bkey\b(?=, amount)/gi, '`key`')
      .replaceAll("ESCAPE '\\'", "ESCAPE '\\\\'")
      .replace(/'(?:''|[^'])*'|@(\w+)/g, (token, name) => {
        if (!name) return token
        names.push(name)
        return '?'
      })
      .replace(/(\b[\w.]+) LIKE \?/gi, 'LOWER($1) LIKE LOWER(?)')
    function execute(...params) {
      const args = names.length ? names.map(name => params[0][name]) : params
      try {
        return call({ sql, args: args.map(v => v ?? null) })
      } catch (error) {
        if (ignoreDuplicate && error.code === 'ER_DUP_ENTRY') return { changes: 0 }
        throw error
      }
    }
    return { run: execute, all: execute, get: (...params) => execute(...params)[0] }
  }
  return {
    dialect: 'mysql', exec: control, get open() { return open }, prepare, transaction,
    close() {
      if (!open) return
      try { call({ close: true }, 3000) } finally { stop() }
    },
  }
}
