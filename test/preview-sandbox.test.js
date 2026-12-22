// The preview runs code from anywhere: fetched pages and the AI. It must
// not reach PeerPad's page, where PeerSky's AI and memory are, so it is
// sandboxed without allow-same-origin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const editor = readFileSync(new URL('../codeEditor.js', import.meta.url), 'utf8')
const share = readFileSync(new URL('../share.js', import.meta.url), 'utf8')

test('the preview frame is sandboxed with an origin of its own', () => {
  const frame = /<iframe id="viewer"[^>]*>/.exec(html)?.[0]
  assert.ok(frame, 'the preview frame is there')
  const sandbox = /sandbox="([^"]*)"/.exec(frame)?.[1]
  assert.ok(sandbox !== undefined, 'it has a sandbox')
  const allowed = sandbox.split(/\s+/)
  assert.ok(allowed.includes('allow-scripts'))
  assert.ok(!allowed.includes('allow-same-origin'), 'never the same origin as PeerPad')
  assert.ok(!allowed.includes('allow-top-navigation'), 'never moves the tab')
  assert.ok(!allowed.includes('allow-popups-to-escape-sandbox'))
})

test('pages that use storage get a store of their own instead of an error', () => {
  // In share.js, which AI Chat's site previews use too.
  const shim = /export const STORAGE_SHIM = `([\s\S]*?)`;/.exec(share)?.[1]
  assert.ok(shim, 'the shim is there')
  assert.match(editor, /import \{ STORAGE_SHIM, inertLinks, scriptFor \} from '\.\/share\.js';/)
  assert.match(editor, /<script>\$\{STORAGE_SHIM\}<\/script>\s*<style>\$\{getPreviewCSS\(\)\}/)
  // A window whose storage throws, as in a sandbox.
  const window = {}
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { get () { throw new Error('SecurityError') }, configurable: true })
  }
  vm.runInNewContext(shim, { window, Map, Array, String })
  window.localStorage.setItem('a', 1)
  assert.equal(window.localStorage.getItem('a'), '1')
  assert.equal(window.localStorage.length, 1)
  assert.equal(window.localStorage.key(0), 'a')
  assert.equal(window.sessionStorage.getItem('a'), null)
  window.localStorage.clear()
  assert.equal(window.localStorage.length, 0)
})

test('a preview update writes nothing of the page to the console', () => {
  // Local AI updates the preview as it writes, many times a second.
  const update = editor.slice(editor.indexOf('export function update()'))
  assert.doesNotMatch(update.slice(0, update.indexOf('\n}\n')), /console\.log/)
})
