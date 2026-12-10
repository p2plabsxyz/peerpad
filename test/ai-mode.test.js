// What a prompt asks of the page. Every prompt built a new page in five
// steps: "I want bikini emoji instead of a bird", asked of a flappy bird
// game, made a whole other app.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { chooseMode, modeFor, isStarter, asksForNewPage, READ_VERBS, CHANGE_WORDS } from "../ai-mode.js";
import { STARTER_PROJECT } from "../starter.js";

const game = { html: '<main id="game">\n  <section id="bird">🐦</section>\n</main>', css: "#bird { font-size: 30px; }", js: "let score = 0;" };
const empty = { html: "", css: " \n", js: "" };

describe("what a prompt asks of the page", () => {
  it("changes the page in the panes when a change is asked for, the flappy bird ask first", () => {
    for (const prompt of [
      "I want bikini emoji instead of a bird", "Use a bikini emoji for the bird", "Make the bird bigger", "Add a high score",
      "Can you make the pipes green?", "Fix the bug where the score does not reset", "The bird should flap slower",
      "I'd like a restart button", "Center the title", "Slow down the pipes", "Replace the bird with a bikini",
      "Show the score at the top", "Put the score in the page", "Add a New game button", "Make a game over screen", "Make it harder"
    ]) {
      assert.equal(chooseMode(prompt, game), "edit", prompt);
    }
  });

  it("answers a question or an ask that only reads the code, and leaves the page as it is", () => {
    for (const prompt of [
      "how does the score work?", "explain the code", "What does this page do?", "Explain why it uses canvas instead of divs",
      "Should I use canvas?", "Is the jump too high?", "I want to know how the score works", "I need help with the score",
      "Show me the code for the score", "List the functions", "Summarize the JavaScript", "Can the bird be red?", "Thanks!"
    ]) {
      assert.equal(chooseMode(prompt, game), "question", prompt);
    }
  });

  it("builds a new page in empty panes, a page described in the starter page, and one asked for", () => {
    assert.equal(chooseMode("a page about cats", empty), "new");
    assert.equal(chooseMode("how does it work?", empty), "new");
    // The starter page is PeerPad's: a page described there is a new one,
    // and a change or a question is about it.
    const starter = { html: STARTER_PROJECT.html, css: STARTER_PROJECT.css, js: STARTER_PROJECT.javascript };
    assert.equal(isStarter(starter), true);
    assert.equal(chooseMode("A flappy bird game", starter), "new");
    assert.equal(chooseMode("Make the button red", starter), "edit");
    assert.equal(chooseMode("how does the button work?", starter), "question");
    assert.equal(chooseMode("explain the code", starter), "question");
    // Changed by the person, it is theirs.
    const theirs = { ...starter, html: starter.html.replace("Say hi", "Say hello") };
    assert.equal(isStarter(theirs), false);
    assert.equal(chooseMode("A flappy bird game", theirs), "question");
    for (const prompt of [
      "Make a todo app", "Make a simple flappy bird game", "Create a landing page for my bakery", "Start over with a snake game",
      "Make another game where you catch apples", "From scratch, a calculator", "Build me a new app: a timer", "Scrap the whole page and make a quiz"
    ]) {
      assert.equal(chooseMode(prompt, game), "new", prompt);
      assert.equal(asksForNewPage(prompt), true, prompt);
    }
    // A thing on the page called new, or a question about a new page, is none.
    for (const prompt of ["Add a New game button", "Add a new game mode", "Make a button that restarts the game", "What is a new page?", "Add another pipe"]) {
      assert.equal(asksForNewPage(prompt), false, prompt);
    }
  });

  it("sent together, a new page wins, then a change, then an answer", () => {
    assert.equal(modeFor(["explain the code", "how does the score work?"], game), "question");
    assert.equal(modeFor(["explain the code", "make the bird bigger"], game), "edit");
    assert.equal(modeFor(["make the bird bigger", "make a todo app"], game), "new");
    assert.equal(modeFor(["explain the code"], empty), "new");
  });

  it("has P2PMD's words: a noun for a part of a page changes nothing", () => {
    for (const noun of ["list", "table", "heading", "title", "section", "button", "score", "code", "style"]) {
      assert.equal(CHANGE_WORDS.includes(noun), false, noun);
    }
    assert.ok(READ_VERBS.includes("explain") && READ_VERBS.includes("summarize"));
    assert.ok(Object.isFrozen(READ_VERBS) && Object.isFrozen(CHANGE_WORDS));
  });
});
