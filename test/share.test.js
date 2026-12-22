// Publishing, as PeerPad and AI Chat's sites do it, over a fetch that writes
// down what it was asked.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { inertLinks, publish, scriptFor } from '../share.js'

let asked = []
let answer = () => new Response('', { status: 200 })
beforeEach(() => {
  asked = []
  answer = () => new Response('', { status: 200 })
  globalThis.fetch = async (url, options = {}) => {
    asked.push({ url, method: options.method, body: options.body })
    if (String(url).startsWith('hyper://localhost/?key=')) return new Response(`hyper://${'a'.repeat(52)}/`)
    return answer(url, options)
  }
})

const page = (name, text = '<!DOCTYPE html><p>Hi</p>', type = 'text/html') => new File([text], name, { type })

test('PeerPad\'s page goes to its drive by its own name, as before', async () => {
  const url = await publish({ protocol: 'hyper', files: [page('my/page.html')], driveName: 'p2p-editor' })
  assert.equal(asked[0].url, 'hyper://localhost/?key=p2p-editor')
  assert.equal(asked[1].method, 'PUT')
  // A title with a slash stays one name.
  assert.equal(asked[1].url, `hyper://${'a'.repeat(52)}/my%2Fpage.html`)
  assert.equal(url, asked[1].url)
})

test('one page on IPFS goes as itself, with the page that published it', async () => {
  answer = () => new Response('', { status: 200, headers: { Location: 'ipfs://bafy1/' } })
  const url = await publish({ protocol: 'ipfs', files: [page('index.html')], origin: 'peersky://p2p/peerpad/' })
  assert.equal(asked[0].url, 'ipfs://bafyaabakaieac/index.html?peerskyOrigin=peersky%3A%2F%2Fp2p%2Fpeerpad%2F')
  assert.equal(url, 'ipfs://bafy1/')
})

test('a site keeps its files together in a folder, on Hyper and on IPFS', async () => {
  const files = [page('index.html'), page('css/style.css', 'body{}', 'text/css')]
  const hyper = await publish({ protocol: 'hyper', files, folder: 'daily-suvichar', driveName: 'ai-chat-sites' })
  assert.equal(hyper, `hyper://${'a'.repeat(52)}/daily-suvichar/`)
  assert.deepEqual(asked.slice(1).map((a) => a.url), [`${hyper}index.html`, `${hyper}css/style.css`])

  asked = []
  answer = () => new Response('', { status: 200, headers: { Location: 'ipfs://bafy2/' } })
  assert.equal(await publish({ protocol: 'ipfs', files, folder: 'daily-suvichar' }), 'ipfs://bafy2/')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].url, 'ipfs://bafyaabakaieac/')
  const names = [...asked[0].body.getAll('file')].map((f) => f.name)
  assert.deepEqual(names, ['daily-suvichar/index.html', 'daily-suvichar/css/style.css'])
})

test('says what went wrong, and takes no folder name it could not keep', async () => {
  answer = () => new Response('Cannot PUT file to read-only drive', { status: 403 })
  await assert.rejects(publish({ protocol: 'hyper', files: [page('index.html')], folder: 'site', driveName: 'x' }), /read-only drive/)
  await assert.rejects(publish({ protocol: 'hyper', files: [page('index.html')], folder: '../up', driveName: 'x' }), /cannot be a folder/)
  await assert.rejects(publish({ protocol: 'hyper', files: [], driveName: 'x' }), /Nothing to publish/)
  answer = () => new Response('', { status: 200 })
  await assert.rejects(publish({ protocol: 'ipfs', files: [page('index.html')] }), /IPFS gave no link/)
})

// The browser looks up the name in a <link rel="dns-prefetch"> in a frame
// with no script and a policy that loads nothing, so a page shown still has
// no <link>, however it is written.
test('a page shown still has no <link> to look a name up with', () => {
  const page = '<LINK rel="dns-prefetch" href="http://a.example"><link/rel=preconnect href=//b.example><link\nrel=x><link>'
  assert.equal(inertLinks(page), '<link-off rel="dns-prefetch" href="http://a.example"><link-off/rel=preconnect href=//b.example><link-off\nrel=x><link-off>')
  // Words that only start the same stay as they are.
  assert.equal(inertLinks('<linked>a</linked> <link-x></link-x> <p>link</p>'), '<linked>a</linked> <link-x></link-x> <p>link</p>')
})

test('JavaScript with a static import or export runs as a module', () => {
  const modules = [
    "import { Application } from 'https://unpkg.com/@hotwired/stimulus@3.2.2/dist/stimulus.js'",
    "import 'https://example.com/side.js'",
    "import * as THREE from 'https://example.com/three.js'",
    "  import{a}from'./a.js'",
    'export const a = 1',
    'let a = 1\nexport { a }'
  ]
  for (const js of modules) assert.equal(scriptFor(js), `<script type="module">${js}</script>`, js)
})

test('other JavaScript stays a classic script, so its functions stay global', () => {
  const classic = [
    'function go () {}',
    "import('https://example.com/a.js').then((m) => m.go())",
    "// import x from 'y'",
    '/* export default x */',
    "importScripts('a.js')",
    'exports.a = 1',
    "const s = 'import x from y'",
    ''
  ]
  for (const js of classic) assert.equal(scriptFor(js), `<script>${js}</script>`, js)
})
