import { $ } from './common.js';
import { update, livePane, previewDocument, isStill, stillPage, STILL_SANDBOX } from './codeEditor.js';
import { scheduleDraftSave, holdDraft, releaseDraft } from './dweb.js';
import { SYSTEM_PROMPT, STEPS, PAGE_TOO_LONG, errorText, needsSettings, stripThink, deltaText, nameFrom, codeFrom, liveCode, stepRequest } from './ai-text.js';
import { streamChat, whenSent, combinePrompts, waitStatus, sendsPrompt } from './ai-run.js';
import { createModelMenu, routeText, routeModel, memoryInUse, movedText } from './model-menu.js';
import { createJobStore, dropStoppedBefore, jobsKey, newJobId, stoppedText, holdJob, recoverFree } from './ai-job.js';
import { findLoop, LOOP_CHECK_CHARS, LOOP_STOPPED } from './ai-loop.js';
import { CONTEXT_ENTRIES, askDevices, devicesContext, dropRecordsBefore, memoryContext, newsContext, memoryRecord, memoryKey, readRecord, writeRecord, memoryNews } from './ai-memory.js';
import { historyRows, promptLine, resultOf, useBlocked } from './ai-history.js';
import { modeFor } from './ai-mode.js';
import { PARTS, ONE_STEP, ANSWER_TOKENS, pageMessages, planPageEdit, editSummary, editTokens, EDIT_PRESENCE_PENALTY } from './ai-edit.js';

const APP_ID = 'peerpad';
const PROMPT_STORAGE = 'editor-ai-prompt';
const SETTINGS_URL = 'peersky://settings/llm';
const GENERATE_TITLE = 'Generate (Enter)';
// How often AI memory is looked at for news about the page, at most.
const NEWS_EVERY_MS = 10_000;

const storage = (() => { try { return window.localStorage; } catch { return null; } })();
// PeerPad has one page, so its runs and its memory are kept under one key.
const jobs = createJobStore(storage, jobsKey(APP_ID));
const MEMORY_KEY = memoryKey(APP_ID);

const toggleAiButton = $('#toggleAiButton');
const aiContainer = $('#ai-container');
const aiPromptBox = $('#aiPromptBox');
const generateButton = $('#generateButton');
const sendPromptButton = $('#sendPromptButton');
const aiStatus = $('#ai-status');
const aiLive = $('#ai-live');
const aiLiveLabel = $('#ai-live-label');
const aiLiveText = $('#ai-live-text');
const aiLiveToggle = $('#ai-live-toggle');
const showAiLogButton = $('#showAiLog');
const closeAiLogButton = $('#closeAiLog');
const aiLogDialog = $('#aiLogDialog');
const aiLogs = $('#aiLogs');
const clearDraftButton = $('#clearDraftButton');

const htmlCodeArea = $('#htmlCode');
const cssCodeArea = $('#cssCode');
const javascriptCodeArea = $('#javascriptCode');

try {
    // What was left in the box, empty too once a run took it.
    const saved = localStorage.getItem(PROMPT_STORAGE);
    if (saved != null) aiPromptBox.value = saved;
} catch { }

aiPromptBox.addEventListener('input', () => {
    try { localStorage.setItem(PROMPT_STORAGE, aiPromptBox.value.trim()); }
    catch { }
    if (promptMissing) setStatus('');
    showSendButton();
});

// The model the prompts go to, picked under the prompt. When the one picked
// is gone, the status says so, during a run until its first words.
const picker = createModelMenu({
    appId: APP_ID,
    mount: $('#ai-model'),
    onNotice: (text) => {
        if (!job) return setStatus(text);
        job.notice = text;
        job.showWorking?.();
    }
});

// The panel opens below the editors: bring it into view with the prompt.
function setPanelOpen(open) {
    aiContainer.classList.toggle('hidden', !open);
    toggleAiButton.setAttribute('aria-expanded', String(open));
    if (open) {
        aiPromptBox.focus({ preventScroll: true });
        aiContainer.scrollIntoView({ block: 'nearest' });
        picker.refresh();
        checkMemoryNews();
    }
}

toggleAiButton.addEventListener('click', () => setPanelOpen(aiContainer.classList.contains('hidden')));
// AI turned off in PeerSky's Settings: Local AI is hidden (styles.css),
// and what was open of it closes, History too. PeerSky stops a run that
// was going.
document.addEventListener('peersky-ai-change', () => {
    if (document.documentElement.dataset.peerskyAi !== 'off') return;
    setPanelOpen(false);
    if (aiLogDialog.open) aiLogDialog.close();
    if (historyDialog?.open) historyDialog.close();
});
showAiLogButton.addEventListener('click', () => aiLogDialog.showModal());
closeAiLogButton.addEventListener('click', () => aiLogDialog.close());
closeOnBackdrop(aiLogDialog);

// A click on the dimmed page around a dialog closes it, as Escape does.
function closeOnBackdrop(dialog) {
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
    });
}

function closeButton(label, className = 'ai-dialog-close') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label);
    button.title = label;
    return button;
}

function settingsLink() {
    const link = document.createElement('a');
    link.href = SETTINGS_URL;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open Settings > AI / LLMs';
    return link;
}

async function memoryEnabled() {
    if (!window.llmMemory) return false;
    try { return !!(await window.llmMemory.isEnabled()); } catch { return false; }
}

// Clear memory in Settings > AI / LLMs clears what Local AI kept in this
// page's own storage too, which PeerSky cannot reach: the stopped runs, with
// their prompts and the words so far, and what the page keeps of the memory
// it was made with. PeerSky says when memory was last cleared; what is from
// before goes, as the page loads and each time History opens.
async function forgetCleared() {
    let at = 0;
    try { at = Number(await window.llmMemory?.clearedAt?.(APP_ID)) || 0; } catch { }
    if (!(at > 0)) return;
    dropStoppedBefore(storage, APP_ID, at);
    dropRecordsBefore(storage, APP_ID, at);
}
forgetCleared();

// ---- History ----

// The run going now is on top, marked In progress, and opens the panel as
// it is. Any other item opens as a view in the dialog, never into the
// panes: Use this puts it in, as one change Undo takes back, and never
// while a run goes. Back to current leaves the panes and the run as they
// are.
const historyButton = document.createElement('button');
historyButton.type = 'button';
historyButton.className = 'bar-button quiet';
historyButton.textContent = 'History';
$('#ai-buttons')?.appendChild(historyButton);

let historyDialog = null;
let historyList = null;
let historyView = null;
// The item open in the view: { page, retry } or null for the list.
let viewing = null;
// Each draw of the list or a view, so an older one still loading never
// draws over a newer one.
let historyDraw = 0;
// The In progress card's line that says what the run is doing.
let runningMeta = null;

function ensureHistoryDialog() {
    if (historyDialog) return historyDialog;
    historyDialog = document.createElement('dialog');
    historyDialog.className = 'ai-dialog ai-history-dialog';
    historyDialog.setAttribute('aria-labelledby', 'ppHistoryTitle');

    const header = document.createElement('div');
    header.className = 'ai-dialog-head';
    const title = document.createElement('h2');
    title.id = 'ppHistoryTitle';
    title.textContent = 'AI history';
    const closeBtn = closeButton('Close');
    closeBtn.addEventListener('click', () => historyDialog.close());
    header.append(title, closeBtn);

    historyList = document.createElement('div');
    historyList.id = 'ppHistoryList';
    historyList.className = 'ai-history-list';

    historyView = document.createElement('div');
    historyView.id = 'ppHistoryView';
    historyView.className = 'ai-history-view';
    historyView.hidden = true;
    // The page shows still, as the preview shows a page Local AI wrote
    // (codeEditor.js), in a frame with an origin of its own, so it never
    // reaches PeerPad's page. It runs after Use this, with Run.
    const frame = historyElement('iframe', 'ai-history-frame');
    frame.setAttribute('sandbox', STILL_SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = 'The page from History';
    historyView.append(
        historyElement('button', 'ai-text-button ai-history-back', 'All history'),
        historyElement('p', 'ai-history-when'),
        historyElement('h3', '', 'Prompt'),
        historyElement('p', 'ai-history-view-prompt'),
        historyElement('h3', 'ai-history-text-label'),
        frame,
        historyElement('div', 'ai-history-view-text'),
        historyElement('p', 'ai-history-hint')
    );
    historyView.querySelector('.ai-history-view-text').tabIndex = 0;
    const viewActions = historyElement('div', 'ai-history-view-actions');
    viewActions.append(
        historyElement('button', 'bar-button primary ai-history-use', 'Use this'),
        historyElement('button', 'bar-button quiet ai-history-current', 'Back to current')
    );
    historyView.append(viewActions);
    historyView.querySelector('.ai-history-back').addEventListener('click', () => renderHistory());
    historyView.querySelector('.ai-history-current').addEventListener('click', backToCurrent);
    historyView.querySelector('.ai-history-use').addEventListener('click', () => {
        if (!viewing) return;
        if (viewing.retry) retryFromHistory(viewing.retry);
        else useFromHistory(viewing.page);
    });

    historyDialog.append(header, historyList, historyView);
    closeOnBackdrop(historyDialog);
    // Closed any way, it opens on the list next time, and the page in the
    // frame stops. The event comes a moment later: not when it was opened
    // again meanwhile.
    historyDialog.addEventListener('close', () => {
        if (historyDialog.open) return;
        viewing = null;
        runningMeta = null;
        historyView.querySelector('.ai-history-frame').removeAttribute('srcdoc');
    });
    document.body.appendChild(historyDialog);
    return historyDialog;
}

// A part of the History view, its words as text.
function historyElement(tag, className, text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    if (text) node.textContent = text;
    return node;
}

function historyMessage(...parts) {
    const msg = document.createElement('p');
    msg.className = 'ai-dialog-empty';
    msg.append(...parts);
    return msg;
}

function historyCard(promptText, meta, onOpen, { onDelete = null, extra = null, badge = '' } = {}) {
    const card = document.createElement('div');
    card.className = 'ai-history-item';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    const titleDiv = document.createElement('div');
    titleDiv.className = 'ai-history-prompt';
    if (badge) {
        const mark = document.createElement('span');
        mark.className = 'ai-history-badge';
        mark.textContent = badge;
        titleDiv.append(mark, ' ');
    }
    titleDiv.append(promptLine(promptText));
    const metaDiv = document.createElement('div');
    metaDiv.className = 'ai-history-time';
    metaDiv.textContent = meta;
    card.addEventListener('click', (ev) => {
        if (ev.target.closest('.history-del-btn, .ai-text-button')) return;
        onOpen();
    });
    card.addEventListener('keydown', (ev) => {
        if (ev.target !== card || (ev.key !== 'Enter' && ev.key !== ' ')) return;
        ev.preventDefault();
        onOpen();
    });
    const cardInfo = document.createElement('div');
    cardInfo.className = 'ai-history-text';
    cardInfo.append(titleDiv, metaDiv);
    if (extra) cardInfo.append(extra);
    card.append(cardInfo);
    if (onDelete) {
        const delBtn = closeButton('Delete', 'ai-dialog-close history-del-btn');
        delBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onDelete(card);
        });
        card.append(delBtn);
    }
    return card;
}

function dropCard(card) {
    card.remove();
    if (!historyList.querySelector('.ai-history-item')) historyList.replaceChildren(historyMessage('No history yet.'));
}

function cardFor(row) {
    if (row.kind === 'running') {
        const card = historyCard(row.prompt, row.status || 'Starting…', backToCurrent, { badge: 'In progress' });
        card.classList.add('running');
        runningMeta = card.querySelector('.ai-history-time');
        return card;
    }
    if (row.kind === 'stopped') {
        const stoppedJob = row.job;
        // Runs that stopped before their last step: never in AI memory,
        // kept here with the steps they got through.
        const retryButton = document.createElement('button');
        retryButton.type = 'button';
        retryButton.className = 'ai-text-button';
        retryButton.textContent = retryLabel(stoppedJob);
        retryButton.disabled = !!job;
        if (job) retryButton.title = 'Wait for the run going now to end';
        retryButton.addEventListener('click', (ev) => {
            ev.stopPropagation();
            retryFromHistory(stoppedJob);
        });
        const actions = document.createElement('div');
        actions.className = 'ai-history-actions';
        actions.append(retryButton);
        return historyCard(
            combinePrompts(stoppedJob.prompts),
            `${stoppedText(stoppedJob)} ${capitalized(relTime(stoppedJob.endedAt || stoppedJob.ts))}`,
            () => showStoppedView(stoppedJob),
            {
                onDelete: (card) => {
                    jobs.drop(stoppedJob.id);
                    dropCard(card);
                },
                extra: actions
            }
        );
    }
    const entry = row.entry;
    return historyCard(entry.content, relTime(entry.ts), () => showMemoryView(entry), {
        onDelete: async (card) => {
            if (!window.llmMemory) return;
            try { await window.llmMemory.clear({ sessionId: entry.sessionId }); } catch {}
            dropCard(card);
        }
    });
}

// The list as it is now: the run going, the stopped ones, then memory.
async function renderHistory({ loading = false } = {}) {
    const draw = ++historyDraw;
    viewing = null;
    historyView.hidden = true;
    historyView.querySelector('.ai-history-frame').removeAttribute('srcdoc');
    historyList.hidden = false;
    if (loading) historyList.replaceChildren(historyMessage('Loading…'));
    await forgetCleared();
    const enabled = await memoryEnabled();
    let entries = [];
    if (enabled) {
        try { entries = await window.llmMemory.list({ appId: APP_ID, limit: 200 }); }
        catch { entries = []; }
    }
    if (draw !== historyDraw || !historyDialog.open) return;
    runningMeta = null;
    const rows = historyRows({
        running: job ? { prompt: combinePrompts(job.prompts), status: job.status } : null,
        stopped: jobs.list().stopped,
        entries
    });
    const cards = rows.map(cardFor);
    if (!enabled) cards.push(historyMessage('Memory is off. Turn it on in ', settingsLink(), ' to keep a history.'));
    else if (!rows.length) cards.push(historyMessage('No history yet.'));
    historyList.replaceChildren(...cards);
}

// A page as AI memory keeps it: the three panes, or older ones as HTML. An
// answer to a question about the page is kept as { answer }.
function pageOf(content) {
    try {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed === 'object') {
            const text = (value) => (typeof value === 'string' ? value : '');
            if (typeof parsed.answer === 'string') return { answer: parsed.answer };
            return { html: text(parsed.html), css: text(parsed.css), js: text(parsed.js) };
        }
    } catch { }
    return { html: String(content || ''), css: '', js: '' };
}

// One item, beside the panes: its prompt and the page it made, drawn, to
// look at or put into the panes.
function showView({ when, prompt, label, page = null, text = '', retry = null, answer = false }) {
    historyDraw++;
    runningMeta = null;
    viewing = { page, retry, answer };
    historyView.querySelector('.ai-history-when').textContent = when;
    historyView.querySelector('.ai-history-view-prompt').textContent = prompt;
    historyView.querySelector('.ai-history-text-label').textContent = label;
    const frame = historyView.querySelector('.ai-history-frame');
    const box = historyView.querySelector('.ai-history-view-text');
    frame.hidden = !page;
    if (page) frame.srcdoc = previewDocument(page, { still: true });
    else frame.removeAttribute('srcdoc');
    box.hidden = !!page;
    box.textContent = text || 'Nothing was written.';
    historyView.querySelector('.ai-history-use').textContent = retry ? retryLabel(retry) : 'Use this';
    refreshView();
    historyList.hidden = true;
    historyView.hidden = false;
    historyView.querySelector('.ai-history-back').focus({ preventScroll: true });
}

// Use this, or Retry, as the run is now.
function refreshView() {
    if (!viewing || !historyView) return;
    const use = historyView.querySelector('.ai-history-use');
    const hint = historyView.querySelector('.ai-history-hint');
    let blocked = '';
    if (viewing.retry) {
        blocked = job ? 'running' : '';
        hint.textContent = blocked
            ? 'A run is going. Retry works once it ends, or after Stop.'
            : 'Retry goes on from the step it stopped at, on the panes as they are now.';
    } else {
        const page = viewing.page || { html: '', css: '', js: '' };
        blocked = useBlocked({ text: page.html + page.css + page.js, running: !!job });
        hint.textContent = {
            empty: viewing.answer ? 'An answer leaves the panes as they are.' : 'This run left no page to use.',
            running: 'A run is going. Use this works once it ends, or after Stop.'
        }[blocked] || 'Use this puts this page in place of the three panes. Undo brings them back.';
    }
    use.disabled = !!blocked;
}

async function showMemoryView(entry) {
    const draw = ++historyDraw;
    let sessionEntries;
    try { sessionEntries = await window.llmMemory.list({ sessionId: entry.sessionId }); }
    catch { sessionEntries = []; }
    if (draw !== historyDraw || !historyDialog.open) return;
    const content = resultOf(sessionEntries);
    const page = content ? pageOf(content) : null;
    const when = `From History, ${relTime(entry.ts)}`;
    if (page?.answer !== undefined) showView({ when, prompt: entry.content, label: 'The answer', text: page.answer, answer: true });
    else showView({ when, prompt: entry.content, label: 'The page it made', page });
}

function showStoppedView(stoppedJob) {
    const done = stoppedJob.done || {};
    const steps = [done.name?.name && `Name: ${done.name.name}`, typeof done.plan === 'string' && done.plan.trim()].filter(Boolean).join('\n\n');
    showView({
        when: `${stoppedText(stoppedJob)} ${capitalized(relTime(stoppedJob.endedAt || stoppedJob.ts))}`,
        prompt: combinePrompts(stoppedJob.prompts),
        label: 'What it got to',
        text: steps || stoppedJob.partial || '',
        retry: stoppedJob
    });
}

historyButton.addEventListener('click', () => {
    ensureHistoryDialog().showModal();
    renderHistory({ loading: true });
});

// Out of History, to the panes and the panel as they are, the run too.
function backToCurrent() {
    if (historyDialog?.open) historyDialog.close();
    setPanelOpen(true);
}

// What History shows follows the run: it starts, it ends, it is saved.
function historyChanged() {
    if (!historyDialog?.open) return;
    if (viewing) refreshView();
    else renderHistory();
}

// The In progress card says what the status says.
function historyStatus(current) {
    if (runningMeta && job === current) runningMeta.textContent = current.status;
}

// A page put into the three panes, in place of what they had: Undo takes
// it back.
function useFromHistory(page) {
    if (!page || useBlocked({ text: page.html + page.css + page.js, running: !!job })) return refreshView();
    const before = { ...panes(), still: isStill() };
    // Local AI wrote it, so it shows still until Run.
    stillPage();
    htmlCodeArea.value = page.html;
    cssCodeArea.value = page.css;
    javascriptCodeArea.value = page.js;
    update();
    scheduleDraftSave();
    last = null;
    backToCurrent();
    hideLive();
    setStatus('Put in from History.', 'done');
    offerUndo(before);
}

function retryFromHistory(stoppedJob) {
    if (job) return refreshView();
    backToCurrent();
    retryStopped(stoppedJob);
}

// Memory helpers
function genSessionId() {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

async function saveGenToMemory(prompt, output, sessionId = genSessionId()) {
    if (!(await memoryEnabled())) return '';
    const ts = new Date().toISOString();
    try {
        await window.llmMemory.add({ appId: APP_ID, sessionId, role: 'user', content: prompt, model: '', ts });
        await window.llmMemory.add({ appId: APP_ID, sessionId, role: 'assistant', content: output, model: '', ts });
        return sessionId;
    } catch {
        return '';
    }
}

function capitalized(text) {
    return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function relTime(ts) {
    if (!ts) return '';
    const m = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
    if (m < 1)  return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
}

// The latest of AI memory as the run's context, and the newest entry's time,
// which the page keeps so later entries can be told apart as new, with what
// the person's other devices remember about what it was asked (ai-memory.js
// askDevices). Null with memory off.
async function buildMemoryContext(prompt = '') {
    if (!(await memoryEnabled())) return null;
    try {
        const [entries, items] = await Promise.all([window.llmMemory.list({ limit: CONTEXT_ENTRIES }), askDevices(window.llmMemory, prompt)]);
        const context = memoryContext(entries);
        return { ...context, text: context.text + devicesContext(items) };
    } catch {
        return { text: '', newest: '' };
    }
}

// Status line under the prompt
let promptMissing = false;

function setStatus(text, state = '') {
    promptMissing = false;
    aiStatus.textContent = text;
    aiStatus.dataset.state = state;
}

function showError(message, before = '') {
    setStatus(before + message, 'error');
    if (needsSettings(message)) aiStatus.append(' ', settingsLink());
}

function statusButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ai-text-button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    aiStatus.append(' ', button);
}

// What the steps wrote, open or closed to its one line.
function setLiveOpen(open) {
    aiLive.classList.toggle('closed', !open);
    aiLiveToggle.setAttribute('aria-expanded', String(open));
}

aiLiveToggle.addEventListener('click', () => setLiveOpen(aiLive.classList.contains('closed')));

// Once every step is done, the name and the plan close to one line, out of
// the way of the page. The line opens them again.
function foldLive(summary) {
    if (aiLive.classList.contains('hidden')) return;
    aiLiveLabel.textContent = summary;
    setLiveOpen(false);
}

// The name and the plan as the model writes them, the box kept at its end
// while it is there.
function showLive(label, text) {
    aiLiveLabel.textContent = label;
    setLiveOpen(true);
    const atEnd = aiLiveText.scrollTop + aiLiveText.clientHeight >= aiLiveText.scrollHeight - 16;
    if (aiLiveText.firstChild?.nodeType === Node.TEXT_NODE && aiLiveText.childNodes.length === 1) {
        if (aiLiveText.firstChild.data !== text) aiLiveText.firstChild.data = text;
    } else {
        aiLiveText.textContent = text;
    }
    aiLive.classList.remove('hidden');
    if (atEnd) aiLiveText.scrollTop = aiLiveText.scrollHeight;
}

function hideLive() {
    setLiveOpen(true);
    aiLiveText.textContent = '';
    aiLive.classList.add('hidden');
}

function panes() {
    return { html: htmlCodeArea.value, css: cssCodeArea.value, js: javascriptCodeArea.value };
}

function samePanes(a, b) {
    return !!a && !!b && a.html === b.html && a.css === b.css && a.js === b.js;
}

// Undo puts the three panes back as they were before Generate, unless they
// were changed again since.
function offerUndo(before) {
    const after = panes();
    statusButton('Undo', () => {
        if (job) return;
        if (!samePanes(panes(), after)) {
            setStatus('The panes changed since, so there is nothing to undo.');
            return;
        }
        // Still while the panes change, then still or live as it was.
        stillPage();
        htmlCodeArea.value = before.html;
        cssCodeArea.value = before.css;
        javascriptCodeArea.value = before.js;
        stillPage(before.still);
        update();
        scheduleDraftSave();
        if (last) last.applied = false;
        setStatus('The page is back as it was.', 'done');
    });
}

function offerRetry() {
    if (last) statusButton('Retry', retry);
}

// The run going on: { controller, prompts, model, writing, next, cleared,
// status }. writing turns true with the first words of the answer; status
// is what the status line says of it, History too.
let job = null;
// Prompts sent while the model was writing, for the run after this one.
let waiting = [];
// The last run, for Undo and Retry: { prompts, model, undoTo, after,
// applied, resume, retryOf }. resume holds the steps done when one failed;
// retryOf is the stopped run in History that Retry takes the place of.
let last = null;

function aiAvailable() {
    return !!(window._llmBridge?.chatStream || window.llm?.chat);
}

function setBusy(busy) {
    generateButton.textContent = busy ? 'Stop' : 'Generate';
    generateButton.title = busy ? 'Stop' : GENERATE_TITLE;
    generateButton.classList.toggle('primary', !busy);
    generateButton.classList.toggle('stop', busy);
    // Seen on the bar too, with the panel closed.
    toggleAiButton.classList.toggle('busy', busy);
    showSendButton();
    // History shows a run as it starts; once it ends, when its record is
    // kept (run).
    if (busy) historyChanged();
}

// Send shows while a run goes on and the box has a prompt in it.
function showSendButton() {
    sendPromptButton.classList.toggle('hidden', !job || !aiPromptBox.value.trim());
}

// The prompt out of the box, as a chat takes it, so the next one can be
// written meanwhile.
function takePrompt() {
    aiPromptBox.value = '';
    try { localStorage.setItem(PROMPT_STORAGE, ''); } catch { }
    showSendButton();
}

// Prompts that did not run, back in the box so none is lost.
function putBack(prompts) {
    const text = [...prompts, aiPromptBox.value.trim()].filter(Boolean).join('\n\n');
    aiPromptBox.value = text;
    try { localStorage.setItem(PROMPT_STORAGE, text); } catch { }
    showSendButton();
}

// Prompts run again from the box they were put back in: out of it now.
function takeBack(prompts) {
    if (aiPromptBox.value.trim() === prompts.join('\n\n').trim()) takePrompt();
}

function waitingText() {
    const n = waiting.length;
    return n ? ` · ${n} more ${n === 1 ? 'prompt' : 'prompts'} waiting` : '';
}

function sendPrompt() {
    const prompt = aiPromptBox.value.trim();
    if (!prompt) {
        if (job) return;
        setStatus('Write a prompt first.', 'error');
        promptMissing = true;
        aiPromptBox.focus();
        return;
    }
    if (!aiAvailable()) {
        setStatus('AI is not available on this page.', 'error');
        return;
    }
    takePrompt();
    const action = whenSent({ running: !!job, writing: !!job?.writing });
    if (action === 'start') {
        run([prompt]);
    } else if (action === 'restart') {
        // Nothing written yet: one page for all of them.
        job.next = [...(job.next || job.prompts), prompt];
        job.controller.abort();
    } else {
        waiting.push(prompt);
        job.showWorking?.();
    }
}

function stopRun() {
    if (!job) return;
    const notRun = [...(job.next ? job.next.slice(job.prompts.length) : []), ...waiting];
    job.next = null;
    waiting = [];
    job.controller.abort();
    putBack([...job.prompts, ...notRun]);
}

// The same prompt again with the same model, in place of the last page.
function retry() {
    if (job || !last) return;
    takeBack(last.prompts);
    const undoTo = last.applied && samePanes(panes(), last.after) ? last.undoTo : undefined;
    run(last.prompts, { model: last.model, undoTo, replaces: last.retryOf, mode: last.mode });
}

// The step that failed again, on what the steps before it made.
function retryStep() {
    if (job || !last?.resume) return;
    takeBack(last.prompts);
    const undoTo = !last.applied || samePanes(panes(), last.after) ? last.undoTo : undefined;
    run(last.prompts, { model: last.model, undoTo, resume: last.resume, replaces: last.retryOf, mode: last.mode });
}

// ---- Runs that stopped before their last step ----

function modelOf(stoppedJob) {
    return stoppedJob.model === null ? undefined : stoppedJob.model;
}

// A stopped run of five steps was a new page; one of one step runs again as
// the prompt reads on the panes as they are.
function modeOf(stoppedJob) {
    return stoppedJob.steps > 1 ? 'new' : undefined;
}

// The steps a stopped run got through, to go on from the one it stopped at.
function resumeOf(stoppedJob) {
    if (!(stoppedJob.step > 0) || !stoppedJob.done?.name) return null;
    return { done: { ...stoppedJob.done }, from: Math.min(stoppedJob.step, STEPS.length - 1) };
}

function retryLabel(stoppedJob) {
    const resume = resumeOf(stoppedJob);
    return resume ? `Retry step ${resume.from + 1}` : 'Retry';
}

// A stopped run as it was: its prompt back in the box, and Retry from the
// step it stopped at, on the page as it is now.
function showStopped(stoppedJob) {
    if (job) return;
    if (!aiPromptBox.value.includes(stoppedJob.prompts.join('\n\n'))) putBack(stoppedJob.prompts);
    const resume = resumeOf(stoppedJob);
    last = { prompts: stoppedJob.prompts, model: modelOf(stoppedJob), undoTo: undefined, after: null, applied: false, resume, retryOf: stoppedJob.id, mode: modeOf(stoppedJob) };
    hideLive();
    setStatus(`${stoppedText(stoppedJob)} The panes were not changed.`);
    statusButton(retryLabel(stoppedJob), resume ? retryStep : retry);
}

function retryStopped(stoppedJob) {
    if (job) return;
    const resume = resumeOf(stoppedJob);
    last = { prompts: stoppedJob.prompts, model: modelOf(stoppedJob), applied: false, resume, retryOf: stoppedJob.id, mode: modeOf(stoppedJob) };
    if (resume) retryStep();
    else retry();
}

// A run that was going when the page went (a reload, a crash): stopped, and
// the person picks up from its step. Not when PeerPad runs one in another
// tab.
async function recoverRun() {
    const stoppedJob = await recoverFree(jobs, navigator.locks);
    if (!stoppedJob || job) return;
    showStopped(stoppedJob);
    // Open, so what happened to it is in sight.
    if (aiContainer.classList.contains('hidden')) setPanelOpen(true);
}

// What the model is and where it runs, before its first words say.
async function modelLabel(model) {
    const bridge = window._llmBridge;
    if (!bridge?.modelInfo) return picker.nameOf(model);
    try {
        const info = await bridge.modelInfo(model === undefined ? undefined : { model });
        const name = picker.nameOf(model) || (typeof info?.model === 'string' ? info.model : '');
        return info?.route ? routeText(info.route, name) : name;
    } catch {
        return picker.nameOf(model);
    }
}

// What the box under the status calls a step's words as they come.
function liveLabel(step, done) {
    if (step.key === 'plan') return `Plan for ${done.name.name}`;
    return step.key === 'question' ? 'Answer' : 'Changes';
}

// The name so far of an answer like {"name":"..."} still coming.
function nameSoFar(text) {
    return /"name"\s*:\s*"([^"]*)/.exec(text)?.[1] || '';
}

// The page's words, for telling later what in AI memory is about it.
function pageWords(done) {
    const html = String(done.html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
    return [done.name?.name || '', done.plan || '', html].join('\n');
}

// The step's words go into the page's record of the run as they come, for a
// reload in the middle: once more as the page goes. A reload stops the
// answer before the page is gone, which the run would take for a failure:
// it waits a moment instead, and when the page is still here after all, it
// ends as it would have.
let pageGoing = false;
function goingAway() {
    pageGoing = true;
    jobs.flush();
}
window.addEventListener('beforeunload', goingAway);
window.addEventListener('pagehide', goingAway);
window.addEventListener('pageshow', () => { pageGoing = false; });

function untilPageStays() {
    if (!pageGoing) return null;
    return new Promise((resolve) => setTimeout(() => {
        pageGoing = false;
        resolve();
    }, 2000));
}

async function run(prompts, { model, undoTo, resume, replaces = '', news = null, mode } = {}) {
    const description = combinePrompts(prompts);
    const controller = new AbortController();
    const current = { controller, prompts, model: undefined, writing: false, next: null, cleared: false, notice: '', status: '' };
    job = current;
    last = null;
    hideSuggestion();
    setBusy(true);
    const before = { ...panes(), still: isStill() };
    undoTo = undoTo ?? before;
    // The draft keeps the page as it was until every step is done.
    holdDraft(undoTo);
    // A new page in five steps, or a change to the page or an answer about
    // it in one (ai-mode.js), from the panes the run starts on.
    mode = mode ?? (resume || news ? 'new' : modeFor(prompts, undoTo));
    const steps = mode === 'new' ? STEPS : [ONE_STEP[mode]];
    const done = resume ? { ...resume.done } : {};
    const from = resume ? resume.from : 0;
    let at = from;
    let changed = false;
    if (!resume || mode !== 'new') {
        aiLogs.textContent = '';
        hideLive();
    } else if (done.plan && done.name) {
        // After a reload the plan the steps made is not on the page any more.
        showLive(`Plan for ${done.name.name}`, String(done.plan).trim());
    }
    log(resume ? `Again from step ${from + 1}` : 'Starting generation', description);
    log('Mode', { new: 'New page', edit: 'Change the page', question: 'Question (page unchanged)' }[mode]);

    // Kept as it goes, so a reload stops it at its step.
    const jobId = newJobId();
    jobs.start({ id: jobId, prompts, model: null, step: at, steps: steps.length, label: steps[at].label, done, partial: '' }, { replaces });
    let release = () => {};
    holdJob(navigator.locks, jobs.key, new Promise((resolve) => { release = resolve; }));

    // Going on from a step: the panes the steps before it wrote, back in.
    for (let i = 0; i < from; i++) {
        const step = steps[i];
        if (!step.pane || typeof done[step.key] !== 'string') continue;
        const area = $(step.pane);
        if (area.value !== done[step.key]) {
            stillPage();
            area.value = done[step.key];
            changed = true;
        }
    }
    if (changed) update();

    let where = '';
    // Whether a step of this run has said where it runs, and whether this
    // step has: each step is an answer of its own, which may run on another
    // device than the one before.
    let routed = false;
    let stepRouted = false;
    // Set once a step's answer moved to another device, which the steps
    // after it do not say until they say where they run.
    let moved = false;
    // The model the route names, for where the answer went on.
    let answeredBy = '';
    // Set while the step's answer waits for another to finish.
    let wait = '';
    // The memory the answer holds on the device that runs it.
    let inUse = '';
    current.showWorking = () => {
        if (job !== current) return;
        const notice = current.notice && !current.writing ? current.notice + ' ' : '';
        const of = steps.length > 1 ? ` (${at + 1} of ${steps.length})` : '';
        const doing = wait ? `${wait}…${of && ` · step ${at + 1} of ${steps.length}`}` : `${steps[at].label}${of}…`;
        current.status = `${notice}${doing}${where ? ' · ' + where : ''}${inUse ? ' · ' + inUse : ''}${waitingText()}`;
        setStatus(current.status, 'busy');
        historyStatus(current);
    };
    current.showWorking();

    let pane = null;
    // A change holds the three panes read only until it goes in.
    const held = mode === 'edit' ? PARTS.map((part) => livePane(part.pane)) : null;
    // A change's or an answer's words, once they are all in.
    let answer = '';
    let frame = 0;
    let failure = null;
    let memory = null;
    // A runaway loop in a step's answer, which stops the run at once.
    let loop = null;
    const startedAt = new Date().toISOString();
    try {
        await picker.ready();
        current.model = model !== undefined ? picker.check(model) : picker.model();
        jobs.update(jobId, { model: current.model ?? null });
        modelLabel(current.model).then((text) => {
            if (!routed && text) {
                where = text;
                current.showWorking();
            }
        });
        // A change goes without AI memory, as in P2PMD: a small model wrote
        // what it read there into the page.
        memory = mode === 'edit' ? null : await buildMemoryContext(description);
        const sysMsg = { role: 'system', content: SYSTEM_PROMPT + (memory?.text || '') + (news ? newsContext(news) : '') };

        for (; at < steps.length && !controller.signal.aborted; at++) {
            const step = steps[at];
            stepRouted = false;
            if (moved) {
                moved = false;
                where = answeredBy;
                inUse = '';
            }
            current.showWorking();
            jobs.update(jobId, { step: at, label: step.label, partial: '' });
            log(step.label);
            const args = mode === 'new'
                ? stepRequest(step.key, description, done, sysMsg)
                : { messages: pageMessages(mode, description, undoTo, memory?.text || ''), maxTokens: mode === 'edit' ? editTokens(undoTo) : ANSWER_TOKENS };
            if (mode === 'edit') args.presencePenalty = EDIT_PRESENCE_PENALTY;
            if (current.model !== undefined) args.model = current.model;
            if (step.pane) pane = livePane(step.pane);
            let content = '';
            let checkedAt = 0;
            // Drawn at most once a frame, into the step's pane or the box.
            const draw = () => {
                frame = 0;
                const text = stripThink(content);
                jobs.update(jobId, { partial: text });
                if (step.pane) {
                    const code = liveCode(text, step.tag);
                    if (code != null) pane.show(code);
                } else if (step.key === 'name') {
                    const name = nameSoFar(text);
                    if (name) showLive('Name', name);
                } else if (text.trim()) {
                    showLive(liveLabel(step, done), text.trim());
                }
            };
            await streamChat(args, controller.signal, (value) => {
                const waitNow = waitStatus(value);
                if (waitNow !== null) {
                    wait = waitNow;
                    current.showWorking();
                    return;
                }
                if (wait) {
                    wait = '';
                    current.showWorking();
                }
                // The first piece of a step says where its answer runs
                // (PeerSky's own pages), after one that moved too.
                if (value?.route && !stepRouted) {
                    routed = true;
                    stepRouted = true;
                    where = routeText(value.route, picker.nameOf(current.model));
                    answeredBy = routeModel(value.route, picker.nameOf(current.model));
                    inUse = memoryInUse(value.route);
                    current.showWorking();
                }
                // The device running it stopped and another went on from where
                // it was: the panes go on as they were, and the status names
                // that one.
                if (value?.recovered && typeof value.recovered === 'object') {
                    where = movedText(value.recovered, answeredBy);
                    moved = true;
                    inUse = '';
                    current.showWorking();
                }
                const text = deltaText(value);
                if (!text) return;
                content += text;
                if (!loop && content.length - checkedAt >= LOOP_CHECK_CHARS) {
                    checkedAt = content.length;
                    // The panes are code, which repeats lines on purpose.
                    loop = findLoop(stripThink(content), { code: !!step.pane || mode === 'edit' });
                    if (loop) {
                        controller.abort();
                        return;
                    }
                }
                if (!current.writing && stripThink(content).trim()) {
                    current.writing = true;
                    current.showWorking();
                }
                if (!frame) frame = requestAnimationFrame(draw);
            }, { bridge: window._llmBridge, llm: window.llm });
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            if (loop) {
                // The name or the plan as far as its first copy; a pane goes
                // back as it was, below.
                if (step.key === 'name') hideLive();
                else if (!step.pane) showLive(liveLabel(step, done), loop.kept);
                break;
            }
            if (controller.signal.aborted) break;

            const reply = stripThink(content);
            if (step.key === 'name') {
                done.name = nameFrom(reply);
                log('Metadata', JSON.stringify(done.name, null, 2));
                showLive('Name', done.name.name);
            } else if (step.key === 'plan') {
                done.plan = reply;
                log('Generated plan', reply);
                showLive(`Plan for ${done.name.name}`, reply.trim());
            } else if (!step.pane) {
                answer = reply;
                log(step.label, reply);
            } else {
                const code = codeFrom(reply, step.tag);
                done[step.key] = code;
                log(`${step.label}: done`, code);
                pane.finish(code);
                pane = null;
                changed = true;
            }
            // The step is done: a reload from here goes on from the next.
            jobs.update(jobId, { step: Math.min(at + 1, steps.length - 1), done, partial: '' });
        }
    } catch (error) {
        failure = error;
    } finally {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
    }
    // Kept as going while the page reloads: the next one takes it back.
    await untilPageStays();
    release();

    if (pane) {
        // A pane half written goes back as it was; after Clear, it stays empty.
        if (current.cleared) pane.leave();
        else pane.revert();
        pane = null;
    }
    // A change goes into the panes once it is all written: only what differs
    // (ai-edit.js). Stopped, failed or cleared, the panes stay as they are.
    let edit = null;
    if (held) {
        if (answer.trim() && !loop && !failure && !controller.signal.aborted && !current.cleared) edit = planPageEdit(undoTo, answer, description);
        PARTS.forEach((part, i) => {
            const text = edit?.panes[part.key];
            if (text === undefined || text === $(part.pane).value) return held[i].leave();
            held[i].finish(text);
            changed = true;
        });
        if (changed) update();
    }
    const next = current.next;
    job = null;
    setBusy(false);
    releaseDraft();

    if (next || current.cleared) {
        jobs.end(jobId, 'replaced');
        if (next) run(next, { undoTo });
        else historyChanged();
        return;
    }

    const record = { prompts, model: current.model, undoTo, after: null, applied: false, resume: null, mode };
    if (changed) {
        scheduleDraftSave();
        record.after = panes();
        record.applied = true;
    }
    if (loop) {
        jobs.end(jobId, 'loop');
        log('Stopped', `The model kept repeating itself:\n${loop.unit}`);
        record.resume = { done, from: at };
        last = record;
        setStatus(LOOP_STOPPED, 'error');
        statusButton(at > 0 ? `Retry step ${at + 1}` : 'Retry', retryStep);
        if (changed) offerUndo(undoTo);
    } else if (controller.signal.aborted) {
        jobs.end(jobId, 'stop');
        log('Stopped');
        last = record;
        setStatus(changed ? 'Stopped. Some panes have the new page.' : 'Stopped. Nothing was changed.');
        if (changed) offerUndo(undoTo);
        offerRetry();
    } else if (failure) {
        const message = errorText(failure);
        jobs.end(jobId, 'error', { error: message });
        console.error('Generation error:', failure);
        log('Error', message);
        record.resume = { done, from: at };
        last = record;
        const step = steps[Math.min(at, steps.length - 1)];
        showError(message, at > 0 ? `${step.label} (${at + 1} of ${steps.length}) stopped: ` : '');
        statusButton(at > 0 ? `Retry step ${at + 1}` : 'Retry', retryStep);
        if (changed) offerUndo(undoTo);
    } else if (mode !== 'new' && !answer.trim()) {
        jobs.end(jobId, 'error', { error: 'No content generated.' });
        last = record;
        setStatus('The model sent back nothing. Try again, or pick another model.', 'error');
        offerRetry();
    } else if (mode === 'question') {
        jobs.end(jobId, 'done');
        last = record;
        showLive(liveLabel(steps[0]), answer.trim());
        // Read from its start, as it followed the words down while they came.
        aiLiveText.scrollTop = 0;
        setStatus('Done. The page was not changed.', 'done');
        offerRetry();
        await saveGenToMemory(description, JSON.stringify({ answer: answer.trim() }));
    } else if (mode === 'edit') {
        jobs.end(jobId, 'done');
        last = record;
        if (!edit) {
            showLive('Answer', answer.trim());
            setStatus('The model sent no code, so the page was not changed. What it said is below.');
        } else if (!edit.changed.length) {
            setStatus(edit.cut ? `The answer stopped short, so the page was not changed. ${PAGE_TOO_LONG}` : editSummary(0, []));
        } else {
            setStatus(`Done. ${editSummary(edit.changes, edit.changed)}${edit.cut ? ' The answer stopped short, so the rest of the page stays as it was.' : ''}`, 'done');
            foldLive('What the model wrote');
            offerUndo(undoTo);
            await saveGenToMemory(description, JSON.stringify(record.after));
        }
        offerRetry();
    } else {
        jobs.end(jobId, 'done');
        log('Generation Complete!', 'Your web page has been generated successfully!');
        last = record;
        setStatus('Done. The page is ready.', 'done');
        foldLive(`${STEPS.length} steps done: ${done.name?.name || 'the page'}`);
        offerUndo(undoTo);
        offerRetry();
        const sessionId = genSessionId();
        const saved = await saveGenToMemory(description, JSON.stringify({ html: done.html, css: done.css, js: done.js }), sessionId);
        // Made with AI memory as context: the page keeps what memory it had,
        // to tell later what is new about it.
        if (memory) {
            const usedUpTo = [memory.newest, news?.newest].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0] || startedAt;
            // A new page starts its record over; an update keeps the words the
            // page was asked for, its own prompt only says to update.
            const previous = news ? readRecord(storage, MEMORY_KEY) : null;
            writeRecord(storage, MEMORY_KEY, memoryRecord(previous, { prompt: previous ? '' : description, result: pageWords(done), usedUpTo, sessionId: saved }));
        }
    }

    // Saved to AI memory by now: History lists it as any other.
    historyChanged();
    // What was sent while it wrote runs now.
    if (!job && waiting.length) run(waiting.splice(0));
}

generateButton.addEventListener('click', () => {
    if (job) stopRun();
    else sendPrompt();
});

sendPromptButton.addEventListener('click', sendPrompt);

aiPromptBox.addEventListener('keydown', (event) => {
    if (!sendsPrompt(event)) return;
    event.preventDefault();
    sendPrompt();
});

// Clear empties the three panes (dweb.js), and the prompt with them, and
// ends a run.
clearDraftButton?.addEventListener('click', () => {
    waiting = [];
    if (job) {
        job.cleared = true;
        job.next = null;
        job.controller.abort();
    }
    last = null;
    takePrompt();
    hideLive();
    setStatus('');
    // An empty page has nothing for AI memory to update.
    writeRecord(storage, MEMORY_KEY, null);
    hideSuggestion();
});

// ---- News in AI memory about the page ----

const suggestBox = $('#ai-suggest');
const suggestText = $('#ai-suggest-text');
const suggestUpdate = $('#ai-suggest-update');
const suggestDismiss = $('#ai-suggest-dismiss');
let news = null;
let newsCheckedAt = 0;

function hideSuggestion() {
    news = null;
    suggestBox?.classList.add('hidden');
}

function showSuggestion(found) {
    news = found;
    if (!suggestBox) return;
    suggestText.textContent = `Your AI memory has something new about ${found.topic}. Update this page?`;
    suggestBox.classList.remove('hidden');
}

// Whether entries newer than the ones the page was made with are about it
// (ai-memory.js). Looked at as PeerPad opens, as the panel does, and as the
// person comes back to the tab: never with memory off, never during a run,
// and it changes nothing by itself.
async function checkMemoryNews({ force = false } = {}) {
    if (job) return;
    if (!force && Date.now() - newsCheckedAt < NEWS_EVERY_MS) return;
    newsCheckedAt = Date.now();
    const record = readRecord(storage, MEMORY_KEY);
    if (!record || !(await memoryEnabled())) return hideSuggestion();
    let entries;
    try { entries = await window.llmMemory.list({ limit: 500 }); }
    catch { return; }
    if (job) return;
    const found = memoryNews(record, entries, { appId: APP_ID });
    if (found) showSuggestion(found);
    else hideSuggestion();
}

suggestUpdate?.addEventListener('click', () => {
    if (job || !news) return;
    if (!aiAvailable()) {
        setStatus('AI is not available on this page.', 'error');
        return;
    }
    const found = news;
    const asked = readRecord(storage, MEMORY_KEY)?.prompt.split('\n')[0] || 'The page as it is';
    run([`${asked}\n\nAlso use what is new in my AI memory about ${found.topic}.`], { news: found });
});

suggestDismiss?.addEventListener('click', () => {
    const record = readRecord(storage, MEMORY_KEY);
    if (news && record) writeRecord(storage, MEMORY_KEY, { ...record, dismissedUpTo: news.newest });
    hideSuggestion();
});

window.addEventListener('focus', () => checkMemoryNews());
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkMemoryNews();
});

recoverRun();
checkMemoryNews({ force: true });

function log(label, ...messages) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    aiLogs.appendChild(dt);
    for (const message of messages) {
        const dd = document.createElement('dd');
        dd.textContent = typeof message === 'string' ? message : JSON.stringify(message, null, 2);
        aiLogs.appendChild(dd);
    }
    aiLogDialog.scrollTop = aiLogDialog.scrollHeight;
}
