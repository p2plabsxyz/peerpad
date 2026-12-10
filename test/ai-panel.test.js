// The Local AI panel: the grip that makes the prompt taller sits in
// the box's bottom right corner, the panel's scroll boxes show no bar, it
// drops down once the steps are done, and it can say AI memory has news.
// While the steps run, the draft keeps the page as it was before them, so a
// reload never finds one pane new and two old.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../styles.css", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const generator = await readFile(new URL("../ai-generator.js", import.meta.url), "utf8");
const editor = await readFile(new URL("../codeEditor.js", import.meta.url), "utf8");

// One rule's declarations, by its selector.
function rule(selector) {
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start !== -1, `${selector} is styled`);
  return css.slice(start, css.indexOf("}", start));
}

describe("the prompt box", () => {
  // It was the prompt that grew, so its grip sat at the prompt's own corner:
  // halfway down the box's side, above the model menu.
  it("grows as one box, its grip in the bottom right corner", () => {
    assert.match(rule(".ai-prompt"), /resize: vertical;/);
    assert.match(rule(".ai-prompt"), /overflow: hidden;/);
    assert.match(rule("#aiPromptBox"), /resize: none;/);
    assert.match(rule("#aiPromptBox"), /flex: 1 1 auto;/);
  });

  // It came with an example prompt in it, and Generate sent that example
  // and replaced the three panes.
  it("starts empty, with words that show only as a placeholder", () => {
    const box = /<textarea id="aiPromptBox"[^>]*\splaceholder="([^"]+)"[^>]*>([^<]*)<\/textarea\s*>/.exec(html);
    assert.ok(box, "the prompt box is there");
    assert.ok(box[1].trim());
    assert.equal(box[2], "");
  });

  // Enter made a new line, and only Ctrl/Cmd+Enter sent (ai-run.js
  // sendsPrompt): in AI Chat, Enter sends.
  it("sends on Enter, and the buttons say so", () => {
    assert.match(generator, /aiPromptBox\.addEventListener\(["']keydown["'], \(event\) => \{\s+if \(!sendsPrompt\(event\)\) return;/);
    assert.match(generator, /const GENERATE_TITLE = ["']Generate \(Enter\)["'];/);
    assert.match(html, /id="generateButton"[^>]*title="Generate \(Enter\)"/);
    assert.match(html, /id="sendPromptButton"[^>]*title="Send this prompt too \(Enter\)"/);
    assert.doesNotMatch(generator + html, /Ctrl\/Cmd\+Enter/);
  });
});

describe("the panel's scroll boxes", () => {
  it("scroll without a bar", () => {
    assert.match(css, /#ai-container,\n#ai-container \*,\n\.ai-dialog,\n\.ai-dialog \* \{\n    scrollbar-width: none;\n\}/);
    assert.match(css, /#ai-container::-webkit-scrollbar,\n#ai-container \*::-webkit-scrollbar,[\s\S]*?\{\n    display: none;\n\}/);
  });
});

describe("the panel once the steps are done", () => {
  // It dropped down by itself for a while, and people lost the status, Undo
  // and Retry they were about to use.
  it("stays open: only Local AI closes it", () => {
    assert.doesNotMatch(generator, /dropPanel|collapseAfter|classList\.add\('closing'\)/);
    assert.doesNotMatch(css, /#ai-container\.closing|ai-drop/);
    const hides = generator.match(/aiContainer\.classList\.(?:toggle|add)\('hidden'[^)]*\)/g) || [];
    assert.deepEqual(hides, ["aiContainer.classList.toggle('hidden', !open)"]);
  });

  it("folds the name and the plan to one line, which opens them again", () => {
    assert.match(html, /<button id="ai-live-toggle" type="button" aria-expanded="true" aria-controls="ai-live-text">/);
    assert.match(generator, /setStatus\('Done\. The page is ready\.', 'done'\);\n\s+foldLive\(`\$\{STEPS\.length\} steps done: /);
    assert.match(generator, /aiLiveToggle\.addEventListener\('click', \(\) => setLiveOpen\(aiLive\.classList\.contains\('closed'\)\)\);/);
    assert.match(css, /#ai-live\.closed #ai-live-text \{\n\s+display: none;/);
    // A new step's words open it again.
    assert.match(generator, /aiLiveLabel\.textContent = label;\n\s+setLiveOpen\(true\);/);
  });
});

describe("the settings icon", () => {
  it("opens Settings > AI / LLMs from the panel, in a new tab", () => {
    const link = /<a id="ai-settings"[^>]*>/.exec(html)?.[0];
    assert.ok(link, "the link is in the panel");
    assert.match(link, /href="peersky:\/\/settings\/llm"/);
    assert.match(link, /target="_blank"/);
    assert.match(link, /aria-label="AI \/ LLM settings"/);
    assert.ok(html.indexOf('id="ai-settings"') > html.indexOf('id="ai-container"'));
    assert.match(css, /\.ai-settings::before \{[^}]*--icon-gear/);
  });

  // An error the settings fix links to them by the name Settings gives them.
  it("is named as Settings names it in the link under an error", () => {
    assert.match(generator, /link\.textContent = ["']Open Settings > AI \/ LLMs["'];/);
    assert.doesNotMatch(generator, /AI\/LLM/);
  });
});

describe("a run stopped by a reload", () => {
  it("shows as a status, never as words in the panes", () => {
    const shown = generator.slice(generator.indexOf("function showStopped("), generator.indexOf("function retryStopped("));
    assert.match(shown, /setStatus\(`\$\{stoppedText\(stoppedJob\)\} The panes were not changed\.`\);/);
    assert.doesNotMatch(shown, /CodeArea\.value\s*=|livePane|update\(\)/);
  });
});

describe("news in AI memory", () => {
  it("has a quiet place in the panel, with Update and Dismiss", () => {
    assert.match(html, /<div id="ai-suggest" class="ai-suggest hidden" role="status">/);
    assert.match(html, /<button id="ai-suggest-update"[^>]*>Update<\/button>/);
    assert.match(html, /<button id="ai-suggest-dismiss"[^>]*>Dismiss<\/button>/);
  });
});

describe("the draft while the steps run", () => {
  it("keeps the panes as they were until every step is done", async () => {
    const dweb = await readFile(new URL("../dweb.js", import.meta.url), "utf8");
    assert.match(dweb, /export function holdDraft\(panes\)/);
    assert.match(dweb, /html: heldPanes \? heldPanes\.html : htmlCodeArea\.value,/);
    assert.match(dweb, /javascript: heldPanes \? heldPanes\.js : javascriptCodeArea\.value,/);
    // Held from the start of a run, let go once it is over.
    assert.match(generator, /undoTo = undoTo \?\? before;\n    \/\/ [^\n]*\n    holdDraft\(undoTo\);/);
    assert.match(generator, /setBusy\(false\);\n    releaseDraft\(\);/);
  });
});

describe("a model that repeats itself", () => {
  it("is stopped as a step streams, its pane put back, and said plainly with Retry step", () => {
    // The panes are code, judged as code, and so is a change to them.
    assert.match(generator, /loop = findLoop\(stripThink\(content\), \{ code: !!step\.pane \|\| mode === 'edit' \}\);\n\s+if \(loop\) \{\n\s+controller\.abort\(\);/);
    assert.match(generator, /jobs\.end\(jobId, 'loop'\);/);
    assert.match(generator, /setStatus\(LOOP_STOPPED, 'error'\);\n\s+statusButton\(at > 0 \? `Retry step \$\{at \+ 1\}` : 'Retry', retryStep\);/);
  });
});

// Each of the five steps is an answer of its own, which may run on another
// device. The status said where the first one ran for the whole run, so
// after a step moved to another device, the steps after it still said they
// had moved.
describe("where each step runs", () => {
  it("is said by each step's first piece, and a move only for the step that moved", () => {
    const steps = generator.slice(generator.indexOf("for (; at < steps.length"));
    assert.match(steps, /const step = steps\[at\];\n\s+stepRouted = false;\n\s+if \(moved\) \{\n\s+moved = false;\n\s+where = answeredBy;/);
    assert.match(steps, /if \(value\?\.route && !stepRouted\) \{\n\s+routed = true;\n\s+stepRouted = true;\n\s+where = routeText\(/);
    assert.match(steps, /if \(value\?\.recovered && typeof value\.recovered === 'object'\) \{\n\s+where = movedText\(value\.recovered, answeredBy\);\n\s+moved = true;/);
  });
});

// An old prompt opened from History while a run went came to nothing, and
// with no run it went over the three panes at once, with no Undo.
describe("History during a run", () => {
  const history = generator.slice(generator.indexOf("// ---- History ----"), generator.indexOf("// Memory helpers"));
  const use = history.slice(history.indexOf("function useFromHistory"), history.indexOf("function retryFromHistory"));

  it("opens an item as a view, and only Use this puts it into the panes", () => {
    assert.ok(history.length > 0 && use.length > 0);
    assert.doesNotMatch(history.replace(use, ""), /CodeArea\.value\s*=/);
    assert.match(history, /\(\) => showMemoryView\(entry\)/);
    assert.match(history, /\(\) => showStoppedView\(stoppedJob\)/);
  });

  it("puts nothing in while a run goes, as one change Undo takes back", () => {
    assert.match(use, /if \(!page \|\| useBlocked\(\{ text: page\.html \+ page\.css \+ page\.js, running: !!job \}\)\) return refreshView\(\);\n\s+const before = \{ \.\.\.panes\(\), still: isStill\(\) \};/);
    assert.match(use, /offerUndo\(before\);/);
    assert.match(history, /use\.disabled = !!blocked;/);
  });

  // Local AI wrote every page in it, so it shows them still, as the preview
  // shows a page Local AI wrote, with no Run: Use this, then Run.
  it("draws the page still, as the preview draws a page Local AI wrote", () => {
    const sandboxes = [...history.matchAll(/setAttribute\('sandbox', ([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(sandboxes, ["STILL_SANDBOX"]);
    assert.match(history, /const frame = historyElement\('iframe', 'ai-history-frame'\);\n\s+frame\.setAttribute\('sandbox', STILL_SANDBOX\);/);
    assert.match(history, /frame\.srcdoc = previewDocument\(page, \{ still: true \}\);/);
    assert.match(editor, /export const STILL_SANDBOX = '';/);
    // The same page builder the preview uses, its storage shim and all.
    assert.match(editor, /export function previewDocument\(\{ html = '', css = '', js = '' \} = \{\}, \{ still = false \} = \{\}\)/);
    assert.match(editor, /const iframeContent = previewDocument\(\{ html: htmlCode, css: cssCode, js: javascriptCode \}, \{ still \}\);/);
  });

  it("lists the run going first, says what it does, and lists it as any other once it is kept", () => {
    assert.match(history, /running: job \? \{ prompt: combinePrompts\(job\.prompts\), status: job\.status \} : null,/);
    assert.match(history, /badge: 'In progress'/);
    assert.match(generator, /current\.status = `[^`]+`;\n\s+setStatus\(current\.status, 'busy'\);\n\s+historyStatus\(current\);/);
    assert.match(generator, /if \(busy\) historyChanged\(\);/);
    assert.match(generator, /\/\/ Saved to AI memory by now: History lists it as any other\.\n\s+historyChanged\(\);\n\s+\/\/ What was sent while it wrote runs now/);
  });

  it("goes back to the panes and the run as they are", () => {
    assert.match(history, /function backToCurrent\(\) \{\n\s+if \(historyDialog\?\.open\) historyDialog\.close\(\);\n\s+setPanelOpen\(true\);\n\}/);
  });
});

describe("the Local AI button", () => {
  // It drew a copy of an icon set's robot. PeerSky has its own now, and the
  // button draws PeerSky's file, so the two never differ.
  it("draws PeerSky's own robot, not a copy", () => {
    assert.match(css, /--icon-robot: url\("peersky:\/\/static\/assets\/svg\/robot\.svg"\);/);
    assert.match(rule("#toggleAiButton .ai-toggle-icon"), /\bmask: var\(--icon-robot\) center \/ contain no-repeat;/);
    assert.doesNotMatch(css, /M8\.5 1\.866/);
  });
});
