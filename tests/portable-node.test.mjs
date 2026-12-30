import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPortableNode, foreignDependencies } from '../scripts/portable-node.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pinnedNode = join(root, '.runtimes', 'node', 'bin', 'node')
const brewNode = '/opt/homebrew/bin/node'
const darwin = { skip: process.platform !== 'darwin' }

test('a binary that links only macOS libraries is shippable', darwin, () => {
  assert.deepEqual(foreignDependencies('/bin/ls'), [])
  assertPortableNode('/bin/ls')
})

test('the pinned runtime is shippable', { skip: process.platform !== 'darwin' || !existsSync(pinnedNode) }, () => {
  assert.deepEqual(foreignDependencies(pinnedNode), [])
})

test('a Homebrew build is refused, with the libraries that would be missing', { skip: process.platform !== 'darwin' || !existsSync(brewNode) }, () => {
  const foreign = foreignDependencies(brewNode)
  assert.ok(foreign.length, 'a Homebrew node links libraries under its own prefix')
  assert.throws(() => assertPortableNode(brewNode), error => error.message.includes(foreign[0]) && /node:setup/.test(error.message))
})
