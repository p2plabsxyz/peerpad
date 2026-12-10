// What a prompt asks of the page: a new page, a change to the one in the
// panes, or an answer. "I want bikini emoji instead of a bird" once built a
// whole new page in place of the game it was about.
//
// P2PMD's rules for a note (its ai-text.js), with the same words: PeerSky's
// test/llm/create-with-ai.test.js keeps the lines that are P2PMD's the same
// as there. Where a page is not a note:
// - Rule 2 names the page and its code, not the note.
// - Rule 4 also takes one thing asked for instead of another ("emoji
//   instead of a bird"), what the person wants or says the page should do,
//   and a few words for a page's looks (use, set, hide, center...). Slides
//   are P2PMD's alone.
// - A new page is made in empty panes, as a new note is, and when one is
//   asked for: "a new game", "start over", "make a todo app". In the
//   starter page PeerPad opens with, a page described is a new one too:
//   that page is PeerPad's, not the person's.
import { STARTER_PROJECT } from "./starter.js";

// Rule 1.
const QUESTION_WORD = /^(what|what's|whats|why|how|who|who's|whom|whose|when|where|which)\b/i;
const QUESTION_VERB = /^(is|are|was|were|does|do|did|has|have|had)\b/i;

// Said before the ask itself, and not part of it.
const POLITE = /^(?:(?:please|pls|kindly|now|ok|okay|hey|hi|and|then|also|just|can you|could you|would you|will you|i want you to|i need you to|i'd like you to|go ahead and)[\s,]+)+/i;

// Rule 2: where in the page it goes.
const PAGE = "(?:page|site|website|app|game|code|html|css|javascript|js|script|preview|screen)";
const INTO_PAGE = new RegExp([
  `\\b(?:put|add|insert|append|prepend|place|paste|write|include|keep|save|move|turn)\\b[^.?!]{0,80}\\b(?:(?:at|to|on|near) the (?:top|bottom|end|start|beginning)|(?:in|into|to|inside|on) (?:the|this|my) ${PAGE}|(?:above|below|under|after|before) (?:the|this|that|it|each|every)\\b|here\\b)`,
  `\\b(?:at|to) the (?:top|bottom|end|start|beginning)(?: of (?:the|this|my) ${PAGE})?\\s*[.!]?$`,
  "\\b(?:replace|overwrite|swap) (?:the|this|my|it)\\b",
  `\\b(?:into|as) (?:the|this|my) ${PAGE}\\b`,
  `\\binstead of (?:the|this|my) ${PAGE}\\b`
].join("|"), "i");

// Rule 3: asks that read the page and leave it alone.
export const READ_VERBS = Object.freeze(["summarize", "summarise", "summary", "sum up", "recap", "tl;dr", "tldr", "explain", "describe", "list", "count", "find", "show", "tell", "give", "name", "identify", "check", "compare", "analyze", "analyse", "review", "critique", "rate", "outline", "extract", "quote", "read", "look", "search", "say", "answer", "define", "guess", "suggest", "recommend"]);
const READS = new RegExp("^(?:" + READ_VERBS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?![\\p{L}\\p{N}])", "iu");

// Rule 4: words for changing it. Nouns for parts of a page (list, table,
// button, title) are not among them: "List the functions" and "Explain the
// score" change nothing.
export const CHANGE_WORDS = Object.freeze(["add", "edit", "modify", "change", "update", "rewrite", "reword", "improve", "fix", "remove", "delete", "drop", "cut", "trim", "replace", "insert", "make", "create", "write", "put", "include", "move", "merge", "split", "format", "reformat", "restructure", "reorganize", "reorder", "sort", "shorten", "condense", "tighten", "expand", "extend", "lengthen", "continue", "finish", "complete", "translate", "convert", "transform", "turn", "rephrase", "paraphrase", "simplify", "elaborate", "proofread", "correct", "revise", "refine", "polish", "enhance", "optimize", "beautify", "clean", "tidy", "append", "prepend", "swap", "rename", "number", "bold", "italicize", "underline", "highlight", "indent", "dedent", "wrap", "unwrap", "generate", "compose", "draft", "capitalize", "lowercase", "uppercase", "do"]);
const CHANGES = new RegExp("\\b(?:" + CHANGE_WORDS.join("|") + ")\\b", "i");

// Rule 4 on a page: one thing in place of another; what the person wants of
// it, unless they want to know something; what it should do, said of it
// ("the bird should flap slower", never "Should I..."); and a word for its
// looks that starts the ask.
const PAGE_CHANGES = new RegExp([
  "\\binstead of\\b",
  "^i(?: want| need| wish| prefer| would like|'d like| would prefer|'d prefer)\\b(?! (?:to (?:know|understand|learn|ask|see (?:how|why|what|where|which|if|whether))|help)\\b)",
  "^\\S.*\\bshould\\b",
  "^(?:use|set|hide|center|centre|align|resize|recolou?r|restyle|style|colou?r|animate|slow|speed)\\b"
].join("|"), "i");

// A new page asked for by name. A thing on the page that is called new
// ("a New game button") is no new page: the word after it says.
const ENDS = "(?=\\s*$|\\s*[.,:;!?]|\\s+(?:about|for|with|that|which|where|called|named|like|from|of|to|in|on|using|instead)\\b)";
const KIND = "(?:page|site|website|web ?page|app|application|game|project|tool|calculator|quiz)";
const NEW_PAGE = new RegExp([
  `\\b(?:a|an) (?:new|different|separate|fresh) ${KIND}${ENDS}`,
  `\\banother ${KIND}${ENDS}`,
  "\\bfrom scratch\\b",
  "\\bstart (?:over|again|afresh|fresh)\\b",
  `\\b(?:replace|scrap|discard|throw away|ditch|redo) (?:the |this |my )?(?:whole|entire) (?:${KIND}|code|thing)\\b`,
  `^(?:make|create|build|write|generate|code|design|i want|i need|i'd like|i would like)(?: me)? (?:a|an) (?:[\\p{L}\\p{N}'-]+ ){0,3}?${KIND}${ENDS}`
].join("|"), "iu");

function ask(prompt) {
  return String(prompt || "").trim().replace(/[‘’]/g, "'");
}

export function isQuestion(prompt) {
  const text = ask(prompt);
  return QUESTION_WORD.test(text) || (QUESTION_VERB.test(text) && text.includes("?"));
}

// Whether a prompt asks for a change to the page (rules 2 to 4).
export function isEditRequest(prompt) {
  const text = ask(prompt).replace(POLITE, "");
  if (INTO_PAGE.test(text)) return true;
  if (READS.test(text)) return false;
  return CHANGES.test(text) || PAGE_CHANGES.test(text);
}

// Whether a prompt asks for a page in place of the one in the panes.
export function asksForNewPage(prompt) {
  return !isQuestion(prompt) && NEW_PAGE.test(ask(prompt).replace(POLITE, ""));
}

function isBlank({ html = "", css = "", js = "" } = {}) {
  return !String(html + css + js).trim();
}

// The page PeerPad opens with the first time, as it was.
export function isStarter({ html = "", css = "", js = "" } = {}) {
  const same = (a, b) => String(a).trim() === String(b).trim();
  return same(html, STARTER_PROJECT.html) && same(css, STARTER_PROJECT.css) && same(js, STARTER_PROJECT.javascript);
}

// "new" builds a page in five steps, "edit" changes the page in the panes,
// and "question" answers in the panel and leaves the page as it is.
export function chooseMode(prompt, panes) {
  if (isBlank(panes) || asksForNewPage(prompt)) return "new";
  if (isQuestion(prompt)) return "question";
  if (isEditRequest(prompt)) return "edit";
  return isStarter(panes) && !READS.test(ask(prompt).replace(POLITE, "")) ? "new" : "question";
}

// Prompts sent together, as one run does them: a new page when any asks for
// one, an edit when any asks for one, and an answer otherwise.
export function modeFor(prompts, panes) {
  const modes = [].concat(prompts).filter((p) => String(p || "").trim()).map((p) => chooseMode(p, panes));
  if (isBlank(panes) || modes.includes("new")) return "new";
  return modes.includes("edit") ? "edit" : "question";
}
