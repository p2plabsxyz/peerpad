// The text side of Local AI, apart from the page so it can be tested
// without one: the five steps of a page and what each asks the model, the
// code in an answer, and what an error tells a person.

export const SYSTEM_PROMPT = 'You are a programmer\'s assistant that helps users create simple web pages.';

// The five steps of a page, one answer each. A step with a pane writes into
// it as the words come.
export const STEPS = [
    { key: 'name', label: 'Naming the page' },
    { key: 'plan', label: 'Planning it' },
    { key: 'html', label: 'Writing the HTML', pane: '#htmlCode' },
    { key: 'js', label: 'Writing the JavaScript', pane: '#javascriptCode', tag: 'script' },
    { key: 'css', label: 'Writing the CSS', pane: '#cssCode', tag: 'style' }
];

// The message alone, without what Electron wraps around an error from
// PeerSky, and the network's own words for a server that is gone put plainly.
export function errorText(error) {
    const message = String(error?.message || error || 'Something went wrong')
        .replace(/^Error invoking remote method '[^']*': /, '')
        .replace(/^[A-Za-z]*Error: /, '')
        .replace(/^Unable to generate chat (stream|completion): /, 'Model error: ');
    if (/^(fetch failed|connect ECONNREFUSED)/i.test(message)) return 'Could not reach the model. Check that it is running.';
    if (/^(terminated|other side closed|socket hang up)/i.test(message)) return 'The answer was cut off. Try again.';
    // The AI mesh gives a request on another device so long in all.
    if (/^The (request|pipeline) took too long/.test(message)) return 'The model took too long. The device running it may be busy or slow.';
    // The engine's words come with llama.cpp's own log lines after them.
    if (/^llama\.cpp stopped/.test(message)) return 'The model stopped while it was writing.';
    // PeerSky's words for too much to read are AI Chat's ("this chat", "fewer
    // files"): here it is the page's code.
    if (/^This chat is more than the model can read at once/.test(message)) return PAGE_TOO_LONG;
    // Anything else in its first line, short: a server's own error can go on
    // to quote the whole request, prompt and memory and all.
    const line = message.split('\n')[0].trim();
    return line.length > MAX_ERROR ? line.slice(0, MAX_ERROR - 3).trimEnd() + '...' : line;
}

const MAX_ERROR = 300;

export const PAGE_TOO_LONG = "This page's code is more than the model can read at once. Ask for a smaller page, or for one change at a time.";

// Errors that the AI settings fix: no model yet, AI turned off, a model that
// cannot be reached, or one that sends the person there.
export function needsSettings(message) {
    return /^(No model yet|LLM API is disabled|Could not reach the model)/.test(message) || /Settings > AI \/ LLMs/.test(message);
}

// A model's thinking is never part of what it wrote: the answer is what
// comes after it, and nothing while the thinking is still open. PeerSky's
// engine sends thinking apart. Another server, or a device on an older
// PeerSky, may send it inside the answer: between <think> and </think> at
// its start, or with no opening tag at all, from a model whose prompt opened
// the block (DeepSeek R1 and its distills). What stands before a </think>
// that nothing opened is thinking once an answer follows it. Such a tag
// starts its line or ends it. A tag inside code is text, and so are tags
// the answer only names. AI Chat reads it the same way (markdown.js).
export function stripThink(text) {
    const value = String(text ?? '');
    if (!/<\/?think>/i.test(value)) return value;
    let answer = '';
    // Inside a block an opening tag began.
    let inside = false;
    // What stood before the last closing tag nothing opened.
    let before = null;
    let found = false;
    // Opening tags the answer only named, not yet closed.
    let named = 0;
    // Inside a fenced code block: the mark that opened it.
    let fence = '';
    const say = (piece) => {
        if (inside || !piece) return;
        if (/\S/.test(piece)) before = null;
        answer += piece;
    };
    for (let pos = 0; pos < value.length;) {
        const end = value.indexOf('\n', pos);
        const line = value.slice(pos, end < 0 ? value.length : end + 1);
        pos += line.length;
        const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
        if (mark && (!fence || (mark[1][0] === fence[0] && mark[1].length >= fence.length))) {
            fence = fence ? '' : mark[1];
            say(line);
            continue;
        }
        if (fence) {
            say(line);
            continue;
        }
        let from = 0;
        // Inside a code span: how many backticks opened it. It ends with its line.
        let span = 0;
        for (let i = 0; i < line.length; i++) {
            if (line[i] === '`') {
                let n = 1;
                while (line[i + n] === '`') n++;
                if (!span) span = n;
                else if (span === n) span = 0;
                i += n - 1;
                continue;
            }
            if (span || line[i] !== '<') continue;
            const tag = /^<(\/?)think>/i.exec(line.slice(i, i + 8));
            if (!tag) continue;
            say(line.slice(from, i));
            const alone = !line.slice(0, i).trim() || !line.slice(i + tag[0].length).trim();
            from = i + tag[0].length;
            i = from - 1;
            if (!tag[1]) {
                // Only at the answer's start: later it is a word of the answer.
                if (!inside && before === null && !/\S/.test(answer)) {
                    inside = true;
                    found = true;
                    answer = '';
                } else if (!inside) {
                    named++;
                    say(tag[0]);
                }
            } else if (inside) {
                inside = false;
            } else if (named > 0 || !alone) {
                // The other half of a tag the answer named, or one in mid-line.
                if (named > 0) named--;
                say(tag[0]);
            } else {
                found = true;
                if (/\S/.test(answer)) before = answer;
                answer = '';
            }
        }
        say(line.slice(from));
    }
    if (!found) return value;
    // Nothing came after the closing tag: what stood before it is the answer.
    if (before !== null && !/\S/.test(answer)) answer = before;
    return answer.replace(/^\s+/, '');
}

// One piece of a streamed answer: a string, or an object whose content is
// the answer. A thinking model's reasoning comes apart and is left out.
export function deltaText(value) {
    if (typeof value === 'string') return value;
    return typeof value?.content === 'string' ? value.content : '';
}

export function extractSection(content, startText, endText) {
    const startIdx = content.indexOf(startText);
    if (startIdx === -1) return content;
    const start = startIdx + startText.length;
    const end = content.indexOf(endText, start);
    if (end === -1) return content;
    return content.slice(start, end);
}

// The name in the first step's answer: {"name":"..."}.
export function nameFrom(reply) {
    const data = extractSection(String(reply || ''), '{', '}');
    try {
        const name = JSON.parse('{' + data + '}').name;
        if (typeof name === 'string' && name.trim()) return { name: name.trim().slice(0, 120) };
    } catch { }
    return { name: 'Generated Page' };
}

// The code in a reply: what its first fenced block holds, without the
// language name after the fence, also when the stop word cut the closing
// fence off. A reply with no fence is all code. Inside <script> or <style>,
// what the tag holds.
export function codeFrom(reply, tag) {
    let code = reply;
    const open = reply.indexOf('```');
    if (open !== -1) {
        const lineEnd = reply.indexOf('\n', open);
        const start = lineEnd === -1 ? reply.length : lineEnd + 1;
        const close = reply.indexOf('```', start);
        code = reply.slice(start, close === -1 ? reply.length : close);
    }
    if (tag) {
        const inner = new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)(?:</' + tag + '>|$)', 'i').exec(code);
        if (inner) code = inner[1];
    }
    return code.replace(/^\s*\n/, '').trimEnd();
}

// The code so far of a reply still coming, for its pane, or null while it is
// too soon to tell code from the words a model may put before it. A pane
// that showed those would empty again when the code began.
export function liveCode(reply, tag) {
    const text = String(reply || '');
    const fence = text.indexOf('```');
    if (fence === -1) {
        const start = text.trimStart();
        if (!start) return null;
        if (!start.startsWith('<') && text.length < 160) return null;
    } else if (text.indexOf('\n', fence) === -1) {
        return null;
    }
    const code = codeFrom(text, tag);
    return code.trim() ? code : null;
}

export function metadataPrompt(description) {
    return `I have a web page I'm trying to make with the following description:
${description}

I want you to come up with a descriptive name for this page.
Make it whimsical and include the main function.

Output in the form of a JSON object that looks like this:
{"name":"Name here"}`;
}

export function planPrompt(description, { name }) {
    return `I would like to make a web page that does the following:
${description}

I'm going to call it "${name}".
Plan how this page should work step by step.
You cannot rely on external files, if you need an image use a unicode symbol, emoji, or make an inline SVG.
Assume the general structure is taken care of, focus on the contents.
What elements do we need in the HTML and what are their IDs?
What function names do we need in the JavaScript?
How should we style layout with CSS?
Do we need user input via forms or keyboard and mouse?
Do not write any code, just the high level description.
Do not provide an example.`;
}

export function htmlPrompt(prompt, { name }, plan) {
    return `I'm planning to make a web page called ${name} with the following description:
${prompt}

Here are the more detailed plans:
${plan}

Now make the HTML for the page.
Just output the body content, don't include html, head, body tags.
You can call JS functions from event handlers like onclick.
Use HTML5 semantic elements where appropriate.
Use the id attribute for elements that will be dynamically modified by JavaScript.
Don't use images unless the user told you their URLs.
Instead of images make SVG or use an emoji.
Make sure to define all elements from the plan.
Don't include any script tags or styles.
No inline CSS either.
Output only the HTML code.`;
}

export function jsPrompt(prompt, { name }, plan, html) {
    return `I'm planning to make a web page called ${name} with the following description:
${prompt}

Here are the more detailed plans:
${plan}

Only follow the JavaScript related plans.

Here's the HTML for the page:
\`\`\`html
${html}
\`\`\`

Now make the JavaScript for the page.
Use let and const for variable names.
Use element.onclick for event handlers.
Use console.log to log steps as they happen.
Make sure to define all the functions from the plan.
Do not use DOMContentLoaded or window.onload.
Only output the JavaScript and nothing else.
Output the JavaScript code inside a code block like this:
\`\`\`javascript
Code Here
\`\`\``;
}

export function cssPrompt(prompt, { name }, plan, html) {
    return `I'm planning to make a web page called ${name} with the following description:
${prompt}

Here's the HTML for the page:
\`\`\`html
${html}
\`\`\`

Here are the more detailed plans:
${plan}

Follow just the CSS related plans.

Now make the CSS for the page.
Use flexbox or grid for layout if needed.
Keep it minimal and functional.
Focus on layout, spacing, and basic styling.
Only provide the CSS and nothing else.
Output the CSS code inside a code block like:
\`\`\`css
Code Here
\`\`\``;
}

// What each step sends, from the page's description and the steps before it.
// How much each step may write. PeerSky's default of 2048 tokens cut a
// long page's HTML, JS or CSS off part way.
export const STEP_TOKENS = { name: 256, plan: 1024, html: 4096, js: 4096, css: 4096 };

export function stepRequest(key, description, done, sysMsg) {
    const system = sysMsg || { role: 'system', content: SYSTEM_PROMPT };
    switch (key) {
        case 'name':
            return { messages: [{ role: 'user', content: metadataPrompt(description) }], maxTokens: STEP_TOKENS.name };
        case 'plan':
            return { messages: [system, { role: 'user', content: planPrompt(description, done.name) }], stop: ['```'], maxTokens: STEP_TOKENS.plan };
        case 'html':
            return { messages: [system, { role: 'user', content: htmlPrompt(description, done.name, done.plan) }], stop: ['<script'], maxTokens: STEP_TOKENS.html };
        case 'js':
            return { messages: [system, { role: 'user', content: jsPrompt(description, done.name, done.plan, done.html) }], stop: ['```\n'], maxTokens: STEP_TOKENS.js };
        case 'css':
            return { messages: [system, { role: 'user', content: cssPrompt(description, done.name, done.plan, done.html) }], stop: ['```\n'], maxTokens: STEP_TOKENS.css };
        default:
            throw new Error('Unknown step: ' + key);
    }
}
