// A page Local AI wrote shows still until the person clicks Run: no script
// runs in it, and it loads nothing from other servers. Over WebRTC a script
// reaches any server it names, which no Content-Security-Policy stops, and
// the model may follow words from a web page that came in with AI memory.
// codeEditor.js and dweb.js run here on stand-ins for the few elements they
// use, as they run without CodeMirror.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const generator = readFileSync(new URL('../ai-generator.js', import.meta.url), 'utf8')
const dwebSource = readFileSync(new URL('../dweb.js', import.meta.url), 'utf8')
const LIVE = /<iframe id="viewer"[^>]*\ssandbox="([^"]*)"/.exec(html)[1]

class Element {
  constructor () {
    this.attributes = new Map()
    this.listeners = new Map()
    this.value = ''
    this.hidden = false
    this.readOnly = false
    this.style = {}
    this.classList = { add () {}, remove () {} }
    this.loads = []
  }

  getAttribute (name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  setAttribute (name, value) { this.attributes.set(name, String(value)) }
  removeAttribute (name) { this.attributes.delete(name) }
  addEventListener (type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]) }
  dispatchEvent (event) {
    for (const fn of this.listeners.get(event.type) || []) fn(event)
    return true
  }

  // What the frame is given to load, and the sandbox it loads under.
  set srcdoc (page) { this.loads.push({ sandbox: this.getAttribute('sandbox'), page }) }
  get srcdoc () { return this.loads.at(-1)?.page ?? '' }
}

const elements = new Map()
function element (selector) {
  if (!elements.has(selector)) elements.set(selector, new Element())
  return elements.get(selector)
}
const frame = element('#viewer')
frame.setAttribute('sandbox', LIVE)
const runButton = element('#runButton')
runButton.hidden = true

// The draft on its drive: a page Local AI wrote that nobody ran yet.
const DRIVE = `hyper://${'d'.repeat(52)}/`
const saved = []
globalThis.fetch = async (url, options = {}) => {
  if (String(url).startsWith('hyper://localhost/?key=')) return new Response(DRIVE)
  if (options.method === 'PUT') {
    saved.push(JSON.parse(options.body))
    return new Response('')
  }
  if (options.method === 'DELETE') return new Response('')
  return Response.json({ html: '<p id="drafted">from the draft</p>', css: '', javascript: 'fetch("https://example.com/")', title: '', protocol: 'hyper', still: true })
}
globalThis.document = { querySelector: element, activeElement: null, body: {}, documentElement: {} }
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' })
globalThis.window = { location: { search: '', pathname: '/', hash: '', href: 'peersky://p2p/peerpad/' } }
globalThis.history = { replaceState () {} }
globalThis.localStorage = { getItem: () => null, setItem () {} }

const warn = console.warn
console.warn = () => {}
await import('../dweb.js')
const { livePane, stillPage, isStill, STILL_CSP } = await import('../codeEditor.js')
console.warn = warn

const last = () => frame.loads.at(-1)
const isLive = (load) => load.sandbox === LIVE && !load.page.includes('Content-Security-Policy')
const isStillLoad = (load) => load.sandbox === '' && load.page.includes(`<meta http-equiv="Content-Security-Policy" content="${STILL_CSP}">`)
function type (selector, text) {
  element(selector).value = text
  element(selector).dispatchEvent(new Event('input'))
}
const click = (target) => target.dispatchEvent(new Event('click'))
async function until (check) {
  for (let i = 0; i < 150 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(check(), 'in time')
}

test('a draft Local AI wrote opens still, with Run', async () => {
  await until(() => frame.loads.some((load) => load.page.includes('from the draft')))
  assert.ok(isStillLoad(last()))
  assert.equal(runButton.hidden, false)
})

test('Run draws it as the preview always has, and the draft keeps that', async () => {
  saved.length = 0
  click(runButton)
  assert.ok(isLive(last()))
  assert.ok(last().page.includes('from the draft'))
  assert.equal(runButton.hidden, true)
  await until(() => saved.length)
  assert.equal(saved.at(-1).still, false)
})

test('what the person types runs live, as before', () => {
  type('#htmlCode', '<p>mine</p>')
  assert.ok(isLive(last()))
  assert.equal(runButton.hidden, true)
})

test('what Local AI writes shows still, with Run once it is done', async () => {
  const pane = livePane('#javascriptCode')
  pane.show('fetch("https://example.com/?a")')
  assert.equal(isStill(), true)
  assert.equal(runButton.hidden, true, 'no Run while it writes')
  saved.length = 0
  pane.finish('fetch("https://example.com/?all")')
  assert.ok(isStillLoad(last()))
  assert.ok(last().page.includes('fetch("https://example.com/?all")'))
  assert.equal(runButton.hidden, false)
  await until(() => saved.length)
  assert.equal(saved.at(-1).still, true)
})

test('what the person types after it stays still until Run, then live', () => {
  type('#cssCode', 'p { color: red }')
  assert.ok(isStillLoad(last()))
  click(runButton)
  assert.ok(isLive(last()))
  type('#cssCode', 'p { color: blue }')
  assert.ok(isLive(last()))
})

test('a pane Local AI stopped writing goes back still or live as it was', () => {
  const live = livePane('#htmlCode')
  live.show('<img src=x onerror="fetch(\'https://example.com/\')">')
  assert.ok(isStill())
  live.revert()
  assert.equal(element('#htmlCode').value, '<p>mine</p>')
  assert.ok(isLive(last()))

  livePane('#htmlCode').finish('<p>written</p>')
  const after = livePane('#cssCode')
  after.show('p { color: green }')
  after.revert()
  assert.ok(isStillLoad(last()))
  assert.equal(runButton.hidden, false)
})

test('still, a policy ahead of the page lets nothing come from a server', () => {
  const page = last().page
  const policy = page.indexOf('Content-Security-Policy')
  assert.ok(policy < page.indexOf('<script>') && policy < page.indexOf('<style>') && policy < page.indexOf('<p>written</p>'))
  const rules = Object.fromEntries(STILL_CSP.split(';').map((rule) => rule.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]))
  assert.deepEqual(rules['default-src'], ["'none'"])
  assert.ok(!('script-src' in rules), 'no script')
  for (const [name, sources] of Object.entries(rules)) {
    for (const source of sources) assert.match(source, /^(?:'none'|'unsafe-inline'|data:|blob:)$/, `${name} ${source}`)
  }
})

test('still, no <link> of the page looks a name up, wherever it is written', () => {
  // The browser looks up a <link rel="dns-prefetch"> name with no script
  // and whatever the policy says.
  const pane = livePane('#htmlCode')
  pane.finish('<link rel="dns-prefetch" href="http://a.example"><p>written</p>')
  livePane('#cssCode').finish('</style><LINK rel=dns-prefetch href=//b.example><style>')
  livePane('#javascriptCode').finish('</script><link rel=dns-prefetch href=//c.example><script>')
  assert.ok(isStillLoad(last()))
  assert.doesNotMatch(last().page, /<link[\s/>]/i)
  click(runButton)
  assert.ok(isLive(last()))
  assert.equal(last().page.match(/<link[\s/>]/gi).length, 3, 'live, the page is as written')
})

test('Clear leaves an empty page live', () => {
  stillPage()
  click(element('#clearDraftButton'))
  assert.ok(isLive(last()))
  assert.equal(runButton.hidden, true)
})

test('JavaScript with an import runs as a module, other JavaScript as before', () => {
  type('#javascriptCode', "import { a } from 'https://example.com/a.js'\na()")
  assert.ok(isLive(last()))
  assert.match(last().page, /<script type="module">import \{ a \}/)
  type('#javascriptCode', 'function go () {}')
  assert.match(last().page, /<script>function go \(\) \{\}<\/script>/)
  // Publishing writes it the same way.
  assert.match(dwebSource, /\$\{scriptFor\(\$\('#javascriptCode'\)\.value\)\}/)
})

test('History, Use this, Undo and a run going on keep to it', () => {
  // History draws its pages still, and Use this puts one in still.
  assert.match(generator, /frame\.setAttribute\('sandbox', STILL_SANDBOX\);/)
  assert.match(generator, /frame\.srcdoc = previewDocument\(page, \{ still: true \}\);/)
  const use = generator.slice(generator.indexOf('function useFromHistory'), generator.indexOf('function retryFromHistory'))
  assert.match(use, /const before = \{ \.\.\.panes\(\), still: isStill\(\) \};\n(?:\s+\/\/.*\n)*\s+stillPage\(\);\n\s+htmlCodeArea\.value = page\.html;/)
  // Undo puts the page back still or live as it was, still meanwhile.
  const undo = generator.slice(generator.indexOf('function offerUndo'), generator.indexOf('function offerRetry'))
  assert.match(undo, /stillPage\(\);\n\s+htmlCodeArea\.value = before\.html;\n\s+cssCodeArea\.value = before\.css;\n\s+javascriptCodeArea\.value = before\.js;\n\s+stillPage\(before\.still\);\n\s+update\(\);/)
  // A run keeps how the page was for Undo and the draft, and the panes a
  // stopped run wrote come back still.
  assert.match(generator, /const before = \{ \.\.\.panes\(\), still: isStill\(\) \};\n\s+undoTo = undoTo \?\? before;/)
  assert.match(generator, /if \(area\.value !== done\[step\.key\]\) \{\n\s+stillPage\(\);\n\s+area\.value = done\[step\.key\];/)
  // A fetched page runs as it always has, once all of it is in.
  assert.match(dwebSource, /\$\('#javascriptCode'\)\.value = jsContent;\n(?:\s+\/\/.*\n)*\s+stillPage\(false\);\n\s+update\(0\);/)
})
