// A change asked of the page goes in as only the lines it changes. It used
// to build a whole new page in place of the one that was there.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { PARTS, pageMessages, partsFrom, mergePart, planPageEdit, editSummary, editTokens, isElided, EDIT_PRESENCE_PENALTY } from "../ai-edit.js";
import { modeFor } from "../ai-mode.js";

const game = {
  html: '<main id="game">\n  <header>Score: <span id="score">0</span></header>\n  <section id="bird">\n    🐦\n  </section>\n  <button id="start">Start</button>\n</main>',
  css: "#game {\n  position: relative;\n  height: 400px;\n}\n\n#bird {\n  position: absolute;\n  font-size: 30px;\n}",
  js: "const GRAVITY = 0.6;\nlet score = 0;\n\nfunction flap() {\n  bird.velocity = -8;\n}\n\nfunction draw() {\n  birdElement.style.top = bird.y + 'px';\n}\n\nstartBtn.addEventListener('click', start);"
};

describe("what the model is told", () => {
  it("gets the whole page, and for a change no AI memory", () => {
    const [system, user] = pageMessages("edit", "I want bikini emoji instead of a bird", game, "\n\nMemory: my dog is Rex");
    assert.doesNotMatch(system.content, /Rex/);
    assert.match(system.content, /Make only the change asked for/);
    // The ask comes after the page, where a small model heeds it.
    assert.match(user.content, /^The page:\n\n```html\n<main id="game">/);
    assert.match(user.content, /\n```\n\nChange: I want bikini emoji instead of a bird$/);
    for (const part of PARTS) assert.ok(user.content.includes("```" + part.fence + "\n" + game[part.key] + "\n```"), part.key);
    const [asked, question] = pageMessages("question", "how does the score work?", game, "\n\nMemory: my dog is Rex");
    assert.match(asked.content, /Answer the question/);
    assert.match(asked.content, /Rex/);
    assert.match(question.content, /\n\nQuestion: how does the score work\?$/);
  });

  // A 4B model sent all three parts of an 11,000 character game back for a
  // change to one: 4096 tokens left a bigger page's JavaScript cut off.
  it("may write the whole page again with room to spare", () => {
    assert.equal(editTokens({ html: "", css: "", js: "" }), 700);
    assert.ok(editTokens({ html: "x".repeat(1071), css: "x".repeat(2921), js: "x".repeat(7381) }) > 4096);
    assert.equal(editTokens({ js: "x".repeat(50_000) }), 8192);
  });
});

describe("what a change runs with", () => {
  // As in P2PMD: the 1.5 of Qwen3.5's model card, which PeerSky puts in where
  // a request names none, pushes a model off words it has written already,
  // and a change writes the page's own code again.
  it("is no presence penalty, and a new page or an answer keeps the model's own", async () => {
    assert.equal(EDIT_PRESENCE_PENALTY, 0);
    assert.equal(modeFor(["Make the bird a bikini emoji"], game), "edit");
    const generator = await readFile(new URL("../ai-generator.js", import.meta.url), "utf8");
    const request = generator.slice(generator.indexOf("const args = mode === 'new'"), generator.indexOf("await streamChat(args"));
    assert.match(request, /\n\s+if \(mode === 'edit'\) args\.presencePenalty = EDIT_PRESENCE_PENALTY;\n/);
    assert.equal(request.match(/presencePenalty/g).length, 1);
  });
});

describe("the code in an answer", () => {
  it("is taken from its blocks, whatever is said around them", () => {
    const found = partsFrom("Sure! Here is the change:\n\n```html\n<p>Hi</p>\n```\n\n```js\nlet a = 1;\n```\n\nLet me know if you want more.");
    assert.deepEqual([found.html, found.css, found.js, found.cut], [["<p>Hi</p>"], [], ["let a = 1;"], false]);
    // A block with no language, by what it holds.
    assert.deepEqual(partsFrom("```\n.a { color: red; }\n```").css, [".a { color: red; }"]);
    assert.deepEqual(partsFrom("```\nconst a = { b: 1 };\n```").js, ["const a = { b: 1 };"]);
    // No block at all, and no HTML: nothing to put in.
    assert.deepEqual(partsFrom("The score goes up by one for each pipe."), { html: [], css: [], js: [], cut: false });
  });

  it("splits a whole document into its HTML, CSS and JavaScript", () => {
    const doc = "```html\n<!DOCTYPE html>\n<html>\n<head>\n  <style>\n    #bird { font-size: 40px; }\n  </style>\n</head>\n<body>\n  <section id=\"bird\">👙</section>\n  <script>\n    let score = 0;\n  </script>\n</body>\n</html>\n```";
    const found = partsFrom(doc);
    assert.deepEqual(found.html, ['<section id="bird">👙</section>']);
    assert.deepEqual(found.css, ["#bird { font-size: 40px; }"]);
    assert.deepEqual(found.js, ["let score = 0;"]);
    // Not when the person's own HTML has a script in it.
    assert.equal(partsFrom(doc, { html: "<script>go()</script>" }).css.length, 0);
  });

  // The 0.8B left its HTML block open and began the CSS one: the CSS went
  // into the HTML pane, fence and all, and the button stayed blue.
  it("ends a block left open where the block of a part begins", () => {
    const card = {
      html: '<main class="card">\n  <button id="greet">Say hi</button>\n</main>',
      css: "button {\n  background: #3b82f6;\n  color: #fff;\n}",
      js: "const button = document.getElementById('greet');"
    };
    const answer = "```html\n" + card.html + "\n\n```css\nbutton {\n  background: #28a745; /* Green */\n  color: #fff;\n}\n```\n\n```javascript\n" + card.js + "\n```";
    const found = partsFrom(answer);
    assert.deepEqual([found.html, found.css, found.js, found.cut], [[card.html], ["button {\n  background: #28a745; /* Green */\n  color: #fff;\n}"], [card.js], false]);
    const plan = planPageEdit(card, answer, "Make the button green");
    assert.equal(plan.panes.html, card.html);
    assert.equal(plan.panes.css, card.css.replace("#3b82f6;", "#28a745; /* Green */"));
    assert.deepEqual(plan.changed.map((part) => part.key), ["css"]);
    // The block of no part inside a block is still its text.
    assert.deepEqual(partsFrom("```javascript\nconst md = `\n```python\nprint(1)\n`;\n```").js, ["const md = `\n```python\nprint(1)\n`;"]);
  });

  it("drops the half line of an answer cut short", () => {
    const found = partsFrom("```javascript\nlet a = 1;\nlet b = 2;\nfunction dr");
    assert.equal(found.cut, true);
    assert.deepEqual(found.js, ["let a = 1;\nlet b = 2;"]);
  });
});

describe("a change into a part", () => {
  it("keeps every line the model wrote again the same, or only spaced another way, as it was", () => {
    const answer = game.js.replace("-8", "-6").replace(/^ {2}/gm, "    ");
    const { text, changes } = mergePart(game.js, answer);
    // The line it changed keeps the code's indent too.
    assert.equal(text, game.js.replace("-8", "-6"));
    assert.equal(changes, 1);
    // Asked about the spacing, the spacing changes.
    assert.equal(mergePart(game.js, answer, { instruction: "Indent with 4 spaces" }).text, answer);
  });

  it("keeps what the answer left out with a // ... line", () => {
    const answer = "const GRAVITY = 0.6;\nlet score = 0;\n\nfunction flap() {\n  bird.velocity = -6;\n}\n\n// ... rest of the code unchanged";
    assert.equal(mergePart(game.js, answer).text, game.js.replace("-8", "-6"));
    assert.ok(isElided("/* ... */") && isElided("<!-- other elements stay the same -->") && isElided("// existing code") && isElided("…"));
    assert.ok(!isElided("// Keep the bird inside the game") && !isElided("const rest = items.slice(1);"));
  });

  it("puts in a function the answer gave alone without losing the rest", () => {
    const answer = "function flap() {\n  bird.velocity = -6;\n  playSound();\n}";
    assert.equal(mergePart(game.js, answer).text, game.js.replace("  bird.velocity = -8;", "  bird.velocity = -6;\n  playSound();"));
    // New code alone, sharing no line with the part, goes after it, and a
    // closing "}" it shares tells nothing of where.
    const added = mergePart(game.css, "#score {\n  color: gold;\n}");
    assert.equal(added.text, game.css + "\n\n#score {\n  color: gold;\n}");
    // A line before the function that starts as one in the code is in its place.
    const speed = mergePart(game.js, "const GRAVITY = 0.4;\n\nfunction flap() {\n  bird.velocity = -8;\n}");
    assert.equal(speed.text, game.js.replace("0.6", "0.4"));
  });

  it("takes lines out only when that was asked for, from a whole answer", () => {
    const without = game.js.replace("\nfunction draw() {\n  birdElement.style.top = bird.y + 'px';\n}\n", "");
    assert.equal(mergePart(game.js, without).text, game.js);
    assert.equal(mergePart(game.js, without, { instruction: "Remove the draw function" }).text, without);
    // Cut short, the end stays whatever was asked.
    const cut = "const GRAVITY = 0.6;\nlet score = 0;";
    assert.equal(mergePart(game.js, cut, { instruction: "Remove the start button", cut: true }).text, game.js);
  });

  it("writes an empty part whole", () => {
    assert.deepEqual(mergePart("", "body { margin: 0; }"), { text: "body { margin: 0; }", changes: 1 });
  });
});

describe("a change into the page", () => {
  // The bird is the HTML's emoji: only that line changes, and the CSS and
  // the JavaScript stay byte for byte.
  it("changes only what was asked, in the parts it was asked of", () => {
    const answer = "Here is the updated HTML:\n\n```html\n<main id=\"game\">\n    <header>Score: <span id=\"score\">0</span></header>\n    <section id=\"bird\">\n        👙\n    </section>\n    <button id=\"start\">Start</button>\n</main>\n```\n\nThe bird is now a bikini.";
    const plan = planPageEdit(game, answer, "I want bikini emoji instead of a bird");
    assert.equal(plan.panes.html, game.html.replace("🐦", "👙"));
    assert.equal(plan.panes.css, game.css);
    assert.equal(plan.panes.js, game.js);
    assert.deepEqual(plan.changed.map((part) => part.key), ["html"]);
    assert.equal(editSummary(plan.changes, plan.changed), "Changed 1 place in the HTML.");
  });

  it("puts in each block given for a part, and says nothing changed when nothing did", () => {
    const answer = "```css\n#bird {\n  position: absolute;\n  font-size: 40px;\n}\n```\n```javascript\nfunction flap() {\n  bird.velocity = -6;\n}\n```";
    const plan = planPageEdit(game, answer, "Bigger bird, softer flap");
    assert.deepEqual(plan.changed.map((part) => part.key), ["css", "js"]);
    assert.equal(editSummary(plan.changes, plan.changed), "Changed 2 places in the CSS and the JavaScript.");
    assert.equal(planPageEdit(game, "```css\n" + game.css + "\n```", "x").changed.length, 0);
    assert.equal(editSummary(0, []), "The model changed nothing in the page. Say what to change another way, and try again.");
    assert.equal(planPageEdit(game, "I cannot do that.", "x"), null);
    // Cut short: said, and the end of the part stays.
    const cut = planPageEdit(game, "```javascript\nconst GRAVITY = 0.4;\nlet score = 0;\n\nfunction fl", "Make the bird fall slower");
    assert.equal(cut.cut, true);
    assert.equal(cut.panes.js, game.js.replace("0.6", "0.4"));
  });
});
