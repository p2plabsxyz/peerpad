// The five steps PeerPad's AI takes to build a page, and what it makes of
// each answer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { STEPS, codeFrom, liveCode, nameFrom, errorText, needsSettings, stepRequest, stripThink, deltaText } from '../ai-text.js';
import { streamChat } from '../ai-run.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the five steps', () => {
    it('names, plans, then writes the HTML, the JavaScript and the CSS into their panes', () => {
        assert.deepEqual(STEPS.map((s) => s.key), ['name', 'plan', 'html', 'js', 'css']);
        assert.deepEqual(STEPS.map((s) => s.pane || null), [null, null, '#htmlCode', '#javascriptCode', '#cssCode']);
    });

    it('sends each step what the steps before it made', () => {
        const done = { name: { name: 'Fast Animal Facts' }, plan: 'A table of animals.', html: '<table id="animals"></table>' };
        const sys = { role: 'system', content: 'sys' };
        const css = stepRequest('css', 'the 10 fastest animals', done, sys);
        assert.equal(css.messages[0], sys);
        assert.match(css.messages[1].content, /Fast Animal Facts/);
        assert.match(css.messages[1].content, /<table id="animals"><\/table>/);
        assert.match(css.messages[1].content, /A table of animals\./);
        assert.deepEqual(css.stop, ['```\n']);
        assert.equal(stepRequest('name', 'x', {}, sys).messages.length, 1);
        assert.deepEqual(stepRequest('html', 'x', done, sys).stop, ['<script']);
        // Code steps may write past PeerSky's default of 2048 tokens.
        for (const key of ['html', 'js', 'css']) assert.equal(stepRequest(key, 'x', done, sys).maxTokens, 4096);
        assert.equal(stepRequest('name', 'x', {}, sys).maxTokens, 256);
    });

    it('reads the name, or makes one up', () => {
        assert.deepEqual(nameFrom('Sure! {"name":"Spider Web Wonder"}'), { name: 'Spider Web Wonder' });
        assert.deepEqual(nameFrom('no json here'), { name: 'Generated Page' });
        assert.deepEqual(nameFrom('{"name": 3}'), { name: 'Generated Page' });
    });
});

describe('the code in an answer', () => {
    it('takes what the first code block holds', () => {
        assert.equal(codeFrom('Here you go:\n```css\nbody { margin: 0; }\n```\nEnjoy', 'style'), 'body { margin: 0; }');
        assert.equal(codeFrom('```javascript\nlet a = 1;', 'script'), 'let a = 1;');
        assert.equal(codeFrom('<script>let b = 2;</script>', 'script'), 'let b = 2;');
        assert.equal(codeFrom('<main id="app"></main>'), '<main id="app"></main>');
    });

    it('shows code in a pane only once it is code', () => {
        assert.equal(liveCode(''), null);
        assert.equal(liveCode('Sure, here is'), null);
        assert.equal(liveCode('```ht'), null);
        assert.equal(liveCode('```html\n'), null);
        assert.equal(liveCode('```html\n<h1>Fa'), '<h1>Fa');
        assert.equal(liveCode('<main>\n  <h1>Fastest'), '<main>\n  <h1>Fastest');
        assert.equal(liveCode('```css\nbody {\n  color: red;', 'style'), 'body {\n  color: red;');
    });

    it('keeps a thinking model\'s thoughts out', () => {
        assert.equal(stripThink('<think>hmm</think>\n<b>hi</b>'), '<b>hi</b>');
        assert.equal(stripThink('<think>still going'), '');
        assert.equal(stripThink('<b>hi</b>'), '<b>hi</b>');
        assert.equal(deltaText({ content: 'a', reasoning_content: 'b' }), 'a');
        assert.equal(deltaText('c'), 'c');
    });

    // DeepSeek R1 and its distills think in a block their prompt opened: the
    // thinking comes with no opening tag, only "</think>" where it ends.
    it('keeps out thinking that has no opening tag', () => {
        const thought = 'Alright, the user wants a page about bees.\nA heading and a button. That should do it.\n';
        const code = '```html\n<h1>Bees</h1>\n```';
        assert.equal(stripThink(`${thought}</think>\n\n${code}`), code);
        assert.equal(stripThink(`\n${thought}\n</think>${code}`), code);
        // The block closed at once, then the model thought on and closed again.
        assert.equal(stripThink(`\n</think>\n\n${thought}</think>\n\n${code}`), code);
        assert.equal(stripThink(`</think>\n\n${code}`), code);
        // While it streams: the tag has come, the code has not.
        assert.equal(stripThink(`${thought}</think>`), thought);
        // The code a step writes is read from the answer alone.
        assert.equal(codeFrom(stripThink(`${thought}</think>\n\n${code}`), 'html'), '<h1>Bees</h1>');
    });

    it('keeps a tag that is part of the answer: in code, or only named', () => {
        for (const text of [
            'Close the block with `</think>` and go on.',
            '```html\n<think>\nplan\n</think>\n<p>hi</p>\n```',
            'DeepSeek R1 thinks between <think> and </think> tags.',
            'Its thinking ends with </think> and the answer follows.'
        ]) assert.equal(stripThink(text), text);
    });
});

describe('a step that takes long', () => {
    // A "10 fastest animals" site stopped on step 5, the CSS, with "The
    // request took too long": the AI mesh gives a request on another device
    // ten minutes in all, however steadily its words come. PeerPad's own wait
    // starts again with each piece, so it never ends a step that is writing.
    it('carries on past any fixed deadline while the words keep coming', async () => {
        const pieces = 15;
        let n = 0;
        const bridge = {
            chatStream: async () => 1,
            iteratorNext: async () => {
                if (n >= pieces) return { done: true };
                await wait(30);
                return { done: false, value: { content: `.c${n++} { }\n` } };
            },
            iteratorReturn: async () => {}
        };
        let css = '';
        const started = Date.now();
        await streamChat({}, new AbortController().signal, (v) => { css += v.content; }, { bridge, firstMs: 100, nextMs: 100 });
        assert.ok(Date.now() - started > 300, 'longer than three waits in all');
        assert.equal(css.split('\n').filter(Boolean).length, pieces);
    });

    it('says so plainly when the mesh gives up on it', () => {
        assert.equal(errorText(new Error("Error invoking remote method 'llm-iterate-next': Error: The request took too long")), 'The model took too long. The device running it may be busy or slow.');
        // A server error that quotes the request shows its first line, short.
        assert.equal(errorText(new Error('Model error: parse error at line 1\nYou write the page the user asks for.')), 'Model error: parse error at line 1');
        assert.equal(errorText(new Error('x'.repeat(5000))).length, 300);
        assert.match(errorText(new Error('The model sent nothing for 2 minutes, so this stopped.')), /sent nothing for 2 minutes/);
        assert.equal(errorText(new Error('llama.cpp stopped while answering: 24.23 I srv operator(): cleaning up before exit...')), 'The model stopped while it was writing.');
        // Too much to read is said of the page, not in AI Chat's words for a chat.
        assert.equal(errorText(new Error("Error invoking remote method 'llm-chat-stream': Error: This chat is more than the model can read at once. Start a new chat, or send fewer or shorter files.")), "This page's code is more than the model can read at once. Ask for a smaller page, or for one change at a time.");
        assert.ok(needsSettings('LLM API is disabled'));
    });

    it('offers to run the step that failed again', async () => {
        const source = await readFile(new URL('../ai-generator.js', import.meta.url), 'utf8');
        assert.match(source, /statusButton\(at > 0 \? `Retry step \$\{at \+ 1\}` : 'Retry', retryStep\);/);
        assert.match(source, /record\.resume = \{ done, from: at \};/);
        assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/);
    });
});
