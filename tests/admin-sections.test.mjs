import test from 'node:test'
import assert from 'node:assert/strict'
import { ADMIN_CAPABILITIES, capabilitiesFor } from '../src/lib/capabilities.js'
import { ADMIN_SECTIONS, adminMenuFor, findAdminSection, resolveAdminSection } from '../src/lib/adminSections.js'

test('every capability has exactly one addressable section', () => {
  const slugs = ADMIN_SECTIONS.map(section => section.slug)
  assert.equal(new Set(slugs).size, slugs.length, 'two sections cannot share a URL')
  assert.deepEqual([...ADMIN_SECTIONS.map(section => section.capability)].sort(), [...ADMIN_CAPABILITIES].sort())
  assert.ok(ADMIN_SECTIONS.every(section => section.slug && section.zh && section.en && section.group))
})

test('the console menu shows a role only what it can open', () => {
  const sectionsFor = role => adminMenuFor(role).flatMap(group => group.sections.map(section => section.slug))
  assert.deepEqual(sectionsFor('user'), [], 'a plain account gets no console menu')
  assert.deepEqual(sectionsFor('admin'), ADMIN_SECTIONS.map(section => section.slug))
  const operator = sectionsFor('operator')
  assert.deepEqual(operator, ['analytics', 'invite-requests', 'invites', 'groups'])
  // An empty group must not leave a heading behind with nothing under it.
  assert.ok(adminMenuFor('operator').every(group => group.sections.length > 0))
  assert.deepEqual(adminMenuFor('operator').map(group => group.id), ['overview', 'applications', 'community'])
})

test('an unknown or forbidden address lands on a section the account can open', () => {
  assert.equal(resolveAdminSection('groups', 'operator').slug, 'groups')
  assert.equal(resolveAdminSection('', 'admin').slug, 'analytics')
  assert.equal(resolveAdminSection('does-not-exist', 'admin').slug, 'analytics')
  // Typing the address of a section this role cannot open must not open it.
  assert.equal(resolveAdminSection('users', 'operator').slug, 'analytics')
  assert.equal(resolveAdminSection('releases', 'operator').slug, 'analytics')
  assert.equal(resolveAdminSection('users', 'user'), null, 'with no capabilities there is nothing to fall back to')
})

test('each section is reachable by exactly the roles holding its capability', () => {
  for (const section of ADMIN_SECTIONS) {
    for (const role of ['user', 'operator', 'admin']) {
      const allowed = capabilitiesFor(role).includes(section.capability)
      assert.equal(resolveAdminSection(section.slug, role)?.slug === section.slug, allowed, `${role} / ${section.slug}`)
    }
  }
  assert.equal(findAdminSection('nope'), null)
})
