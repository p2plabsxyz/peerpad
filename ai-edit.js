// A change to the page in the panes, or a question about it, as P2PMD does
// it for a note (its ai-edit.js): the model gets the page and writes again
// only the parts it changes, and only the lines that differ go into the
// panes. Lines it wrote again the same, or only spaced another way, stay as
// the person had them, and a part it left out stays as it is.
//
// Text only, so it can be tested without a page; ai-generator.js applies it.

// Each part of the page: its key in the panes, its name, and its fence.
export const PARTS = [
    { key: 'html', name: 'the HTML', fence: 'html', pane: '#htmlCode' },
    { key: 'css', name: 'the CSS', fence: 'css', pane: '#cssCode' },
    { key: 'js', name: 'the JavaScript', fence: 'javascript', pane: '#javascriptCode' }
];

// The one step of a change or an answer, as STEPS has the five of a new
// page (ai-text.js).
export const ONE_STEP = {
    edit: { key: 'edit', label: 'Changing the page' },
    question: { key: 'question', label: 'Answering' }
};

// How much an answer may write: a question's short answer, and for a
// change the page again with room to spare (code runs about three
// characters a token), as a small model sends every part back whatever it
// is told. The model's own context still ends it first.
export const ANSWER_TOKENS = 2048;

export function editTokens({ html = '', css = '', js = '' } = {}) {
    return Math.max(700, Math.min(8192, Math.round((html.length + css.length + js.length) / 3) + 700));
}

// A change runs with no presence penalty, as an edit does in P2PMD: it
// writes the page's own code again, and the 1.5 of Qwen3.5's model card,
// which PeerSky puts in where a request names none, pushes a model off
// words it has written already.
export const EDIT_PRESENCE_PENALTY = 0;

function pageText(panes) {
    return PARTS.map((part) => '```' + part.fence + '\n' + String(panes?.[part.key] ?? '').trimEnd() + '\n```').join('\n\n');
}

// What the model is told, the ask after the page: before it, the 4B model
// sent "Make the pipes red" back with nothing changed. A change goes
// without AI memory: a small model wrote what it read there into the page.
export function pageMessages(mode, prompt, panes, memCtx = '') {
    if (mode === 'edit') {
        return [
            { role: 'system', content: 'You change a web page as the user asks. The page has three parts: its HTML (what goes inside <body>), its CSS and its JavaScript. Make only the change asked for and keep everything else as it is. No external files: for a picture use an emoji, a Unicode symbol or inline SVG. Send back each part you changed, complete, in its own code block that starts with ```html, ```css or ```javascript. Leave out the parts you did not change. No explanation.' },
            { role: 'user', content: `The page:\n\n${pageText(panes)}\n\nChange: ${prompt}` }
        ];
    }
    return [
        { role: 'system', content: 'The user has a web page and asks about it. Answer the question in plain words, briefly. Show code only when the answer needs it, and never the whole page again.' + memCtx },
        { role: 'user', content: `The page:\n\n${pageText(panes)}\n\nQuestion: ${prompt}` }
    ];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+#-]*)/;
const LANGS = { html: 'html', htm: 'html', xhtml: 'html', xml: 'html', svg: 'html', css: 'css', js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', ecmascript: 'js' };

// A code block with no language, by what it holds.
function guessPart(code) {
    if (/^\s*</.test(code)) return 'html';
    if (/\b(?:function|const|let|var|document|window|=>)\b/.test(code)) return 'js';
    return /[^{};]+\{[^{}]*:[^{}]*\}/.test(code) ? 'css' : 'js';
}

function dedent(code) {
    const lines = code.split('\n');
    const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length);
    const cut = indents.length ? Math.min(...indents) : 0;
    return lines.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)[0].length))).join('\n').replace(/^\n+|\s+$/g, '');
}

const SCRIPT = /<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)(?:<\/script>|$)/gi;
const STYLE = /<style[^>]*>([\s\S]*?)(?:<\/style>|$)/gi;

// A whole document in an HTML block, as a model writes one whatever it is
// told: its <style> is the CSS, its <script> the JavaScript, its <body> the
// HTML. Not when the person's own HTML has such tags in it.
function splitDocument(code, ownHtml) {
    if (/<(?:script|style)\b/i.test(ownHtml) || !/<(?:script|style|body|html|head)\b/i.test(code)) return { html: code };
    const inner = (re) => [...code.matchAll(re)].map((m) => dedent(m[1])).filter(Boolean).join('\n\n');
    const body = /<body[^>]*>([\s\S]*?)(?:<\/body>|$)/i.exec(code)?.[1]
        ?? code.replace(/<!DOCTYPE[^>]*>|<\/?html[^>]*>|<head[^>]*>[\s\S]*?(?:<\/head>|$)/gi, '');
    const html = dedent(body.replace(SCRIPT, '').replace(STYLE, '').replace(/<\/?body[^>]*>/gi, ''));
    return { html, css: inner(STYLE), js: inner(SCRIPT) };
}

// The parts in an answer, in its code blocks, whatever the model said
// around them: { html: [code...], css: [...], js: [...] }, each part with
// every block for it. `cut` when the last block never closed: the answer
// stopped short, and its last line may be half written, so it goes.
export function partsFrom(reply, { html: ownHtml = '' } = {}) {
    const out = { html: [], css: [], js: [], cut: false };
    const lines = String(reply ?? '').replace(/\r\n?/g, '\n').split('\n');
    const add = (lang, code) => {
        if (!code.trim()) return;
        const key = LANGS[lang.toLowerCase()] || guessPart(code);
        const found = key === 'html' ? splitDocument(code, ownHtml) : { [key]: code };
        for (const [part, text] of Object.entries(found)) if (text && text.trim()) out[part].push(text);
    };
    for (let i = 0; i < lines.length; i++) {
        const open = FENCE.exec(lines[i]);
        if (!open) continue;
        const body = [];
        let closed = false;
        for (i++; i < lines.length; i++) {
            const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
            if (close && close[1][0] === open[1][0] && close[1].length >= open[1].length) {
                closed = true;
                break;
            }
            // A block for a part ("```css") where this one should have
            // closed: the model left the close out. The 0.8B did, and its
            // CSS went into the HTML with the fence.
            const next = FENCE.exec(lines[i]);
            if (next && LANGS[next[2].toLowerCase()] && next[1][0] === open[1][0] && next[1].length >= open[1].length) {
                closed = true;
                i--;
                while (body.length && !body[body.length - 1].trim()) body.pop();
                break;
            }
            body.push(lines[i]);
        }
        if (!closed) {
            out.cut = true;
            body.pop();
        }
        add(open[2], body.join('\n'));
    }
    // No block at all: an answer that is all HTML is the page.
    if (!out.html.length && !out.css.length && !out.js.length && /^\s*</.test(reply || '')) add('html', String(reply).trim());
    return out;
}

// A line a model writes in place of code it left out: "// ...", "/* rest
// of the code unchanged */", "<!-- other elements stay the same -->".
const ELIDED = /^\s*(?:\/\/|\/\*+|<!--|\*)?\s*\(?\s*(?:\.{3,}|…)\s*\)?\s*(?:\*\/|-->)?\s*$|^\s*(?:\/\/|\/\*|<!--)[^\n]*?(?:\.{3}|…|\b(?:rest of|remaining (?:code|functions?|styles?|rules|html|elements?)|unchanged|as before|same as (?:before|above)|(?:stays?|remains?) (?:the )?same|no changes?|(?:existing|previous|original|other) (?:code|functions?|styles?|rules|html|markup|elements?|logic|content))\b)/i;

export function isElided(line) {
    return ELIDED.test(line);
}

// Whether an instruction asks for less, so lines the answer left out mean it.
function asksForLess(instruction) {
    return /\b(delete|remove|shorten|shorter|cut|drop|trim|condense|less|fewer|without|get rid|take out|strip)\b/i.test(String(instruction || ''));
}

// Whether an instruction is about how the code is laid out, so spacing is a
// change too.
function asksForLayout(instruction) {
    return /\b(indent\w*|format\w*|reformat\w*|whitespace|spaces|tabs|pretty|prettify|beautify|tidy)\b/i.test(String(instruction || ''));
}

// Lines either side of this many are compared at most, cell by cell.
const MAX_DIFF_CELLS = 4_000_000;

// The lines the two have in common, as [i, j] pairs in order: the longest
// run of them, the usual table.
function commonLines(ka, kb) {
    let head = 0;
    while (head < ka.length && head < kb.length && ka[head] === kb[head]) head++;
    let tail = 0;
    while (tail < ka.length - head && tail < kb.length - head && ka[ka.length - 1 - tail] === kb[kb.length - 1 - tail]) tail++;
    const pairs = [];
    for (let k = 0; k < head; k++) pairs.push([k, k]);
    const n = ka.length - head - tail;
    const m = kb.length - head - tail;
    if (n && m && n * m <= MAX_DIFF_CELLS) {
        const width = m + 1;
        const table = new Uint32Array((n + 1) * width);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                table[i * width + j] = ka[head + i] === kb[head + j]
                    ? table[(i + 1) * width + j + 1] + 1
                    : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
            }
        }
        for (let i = 0, j = 0; i < n && j < m;) {
            if (ka[head + i] === kb[head + j]) pairs.push([head + i++, head + j++]);
            else if (table[i * width + j + 1] >= table[(i + 1) * width + j]) j++;
            else i++;
        }
    }
    for (let k = tail; k > 0; k--) pairs.push([ka.length - k, kb.length - k]);
    return pairs;
}

// Stands in the answer where a line said code was left out.
const LEFT_OUT = Symbol('left out');

const indentOf = (line) => /^ */.exec(line)[0].length;
// A line with a word in it, which can tell where code is; "}" or "" cannot.
const telling = (line) => /[\p{L}\p{N}]/u.test(line);
// A line that opens a block: a function, a rule, a tag.
const opens = (line) => /[{[(]\s*$/.test(line) || /^\s*<([a-z][\w-]*)\b[^>]*[^/]>\s*$/i.test(line);
// What a line sets or starts: "let speed", "font-size", "bird.velocity".
const headOf = (line) => {
    const head = /^\s*([^\s=:({]+)\s*([^\s=:({]*)/.exec(line);
    return head && telling(head[1]) ? head[1] + ' ' + head[2] : '';
};

// A part as the model wrote it again, put into the part as it was: { text,
// changes } with how many places changed. Lines it wrote the same, or only
// spaced another way, stay as they were, and its lines take the indent of
// the ones they replace. Lines the answer left out stay, unless the
// instruction asked for less of a whole answer. An answer with "// ..." in
// it, one cut short, or one with less than half the lines is only part of
// the code: it goes where its lines meet the code, and what it has before
// or after that goes next to the code, in place of a line that starts the
// same ("let speed = 2" for "let speed = 1"). With nothing in common, it
// goes after the code.
export function mergePart(before, after, { instruction = '', cut = false } = {}) {
    const a = String(before ?? '').replace(/\r\n?/g, '\n').split('\n');
    const b = String(after ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '').split('\n').map((line) => (isElided(line) ? LEFT_OUT : line));
    const filled = (lines) => lines.filter((line) => line !== LEFT_OUT && line.trim()).length;
    if (!filled(a)) return { text: b.filter((line) => line !== LEFT_OUT).join('\n'), changes: filled(b) ? 1 : 0 };
    const partial = cut || b.includes(LEFT_OUT) || filled(b) * 2 < filled(a);
    const less = asksForLess(instruction) && !partial;
    const layout = asksForLayout(instruction);
    const key = (line) => (line === LEFT_OUT ? line : layout ? line.trimEnd() : line.trim().replace(/\s+/g, ' '));
    let changes = 0;
    const counted = (old, out) => {
        if (out.join('\n') !== old.join('\n')) changes++;
        return out;
    };

    // The answer's lines moved as far left or right as `to` in the answer
    // is from `from` in the code.
    const indented = (lines, from, to) => {
        const shift = layout || from == null || to == null ? 0 : indentOf(from) - indentOf(to);
        return lines.map((line) => (line === LEFT_OUT || !shift ? line : shift > 0 ? ' '.repeat(shift) + line : line.slice(Math.min(-shift, indentOf(line)))));
    };
    // Lines between two the code and the answer share (`near`: the pair
    // before them): the answer's in place of the code's, and the code's
    // where a line said they were left out.
    const between = (old, added, near) => {
        if (!added.length) return counted(old, less ? [] : old);
        const first = added.find((line) => line !== LEFT_OUT);
        const lines = old.length ? indented(added, old[0], first) : indented(added, near?.[0], near?.[1]);
        const at = lines.indexOf(LEFT_OUT);
        const out = at === -1 ? lines : [...lines.slice(0, at), ...old, ...lines.slice(at + 1)];
        return counted(old, out.filter((line) => line !== LEFT_OUT));
    };
    // A part's lines before (or after) where it meets the code, from that
    // place out. One that starts as a line of the code there does takes its
    // place; the others go in where they come, and the rest of the code
    // stays.
    const edge = (old, added, side, near) => {
        if (!partial || added.includes(LEFT_OUT)) return between(old, added, near);
        const o = side === 'before' ? [...old].reverse() : old;
        const n = side === 'before' ? [...added].reverse() : added;
        const out = [];
        let at = 0;
        for (const line of n) {
            const head = headOf(line);
            const k = head ? o.findIndex((code, i) => i >= at && headOf(code) === head) : -1;
            if (k === -1) {
                out.push(...indented([line], near?.[0], near?.[1]));
                continue;
            }
            out.push(...o.slice(at, k), ...indented([line], o[k], line));
            at = k + 1;
        }
        out.push(...o.slice(at));
        return counted(old, side === 'before' ? out.reverse() : out);
    };

    const pairs = commonLines(a.map(key), b.map(key));
    let first = pairs.findIndex(([i]) => telling(a[i]));
    if (first === -1) {
        const added = b.filter((line) => line !== LEFT_OUT);
        if (!partial) return { text: added.join('\n'), changes: 1 };
        const end = a[a.length - 1].trim() ? ['', ...added] : added;
        return { text: [...a, ...end].join('\n'), changes: 1 };
    }
    let last = pairs.length - 1;
    while (!telling(a[pairs[last][0]])) last--;
    // Lines that tell nothing ("}", "</div>") still mark where a part ends
    // when they come right after it, past no other block.
    const close = ([i1, j1], [i2, j2]) => i2 - i1 <= j2 - j1 + 2 && !a.slice(i1 + 1, i2).some(opens);
    while (last + 1 < pairs.length && close(pairs[last], pairs[last + 1])) last++;
    while (first > 0 && close(pairs[first - 1], pairs[first])) first--;

    const [i0, j0] = pairs[first];
    const out = edge(a.slice(0, i0), b.slice(0, j0), 'before', [a[i0], b[j0]]);
    for (let k = first; k <= last; k++) {
        const [i, j] = pairs[k];
        out.push(a[i]);
        if (k < last) out.push(...between(a.slice(i + 1, pairs[k + 1][0]), b.slice(j + 1, pairs[k + 1][1]), [a[i], b[j]]));
    }
    const [i, j] = pairs[last];
    out.push(...edge(a.slice(i + 1), b.slice(j + 1), 'after', [a[i], b[j]]));
    return { text: out.join('\n'), changes };
}

// What an answer changes in the panes: { panes, changed, changes, cut }
// with the new text of each part, the parts that changed, how many places,
// and whether the answer stopped short. Null when it held no code at all.
export function planPageEdit(panes, reply, instruction = '') {
    const found = partsFrom(reply, panes);
    if (!PARTS.some((part) => found[part.key].length)) return null;
    const next = { html: panes.html, css: panes.css, js: panes.js };
    const changed = [];
    let changes = 0;
    for (const part of PARTS) {
        const blocks = found[part.key];
        let text = next[part.key];
        blocks.forEach((block, i) => {
            const merged = mergePart(text, block, { instruction, cut: found.cut && i === blocks.length - 1 && part === lastPart(found) });
            text = merged.text;
            changes += merged.changes;
        });
        if (text !== panes[part.key]) {
            next[part.key] = text;
            changed.push(part);
        }
    }
    return { panes: next, changed, changes, cut: found.cut };
}

function lastPart(found) {
    return [...PARTS].reverse().find((part) => found[part.key].length);
}

// How a finished change is said: "Changed 2 places in the JavaScript."
export function editSummary(changes, changed) {
    if (!changed.length) return 'The model changed nothing in the page. Say what to change another way, and try again.';
    const names = changed.map((part) => part.name);
    const where = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    const n = Math.max(changes, changed.length);
    return `Changed ${n} ${n === 1 ? 'place' : 'places'} in ${where}.`;
}
