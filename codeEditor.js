import { $, loadingSpinner, backdrop, iframe, runButton } from './common.js'; // Import common functions
import { STORAGE_SHIM, inertLinks, scriptFor } from './share.js';

// Language mode per pane. htmlmixed keeps inline <script> and <style> coloured
// the same way the published file will read.
const EDITOR_MODES = {
    '#htmlCode': 'htmlmixed',
    '#javascriptCode': 'javascript',
    '#cssCode': 'css'
};

// Turn a plain textarea into a CodeMirror editor with line numbers and syntax
// colours, without any of the surrounding code having to know about it: the
// rest of the app talks to these panes through `textarea.value` and `input`
// events (drafts, fetched projects, AI output), so both keep working below.
function createEditor(selector, mode) {
    const textarea = $(selector);
    const editor = CodeMirror.fromTextArea(textarea, {
        mode,
        lineNumbers: true,
        lineWrapping: true,
        matchBrackets: true,
        autoCloseBrackets: true,
        autoCloseTags: mode === 'htmlmixed',
        indentUnit: 2,
        tabSize: 2,
        placeholder: textarea.placeholder,
        theme: 'peerpad'
    });

    // Point textarea.value at the editor's document. fromTextArea only syncs
    // the two on save, which is too late for code that reads a pane mid-edit.
    Object.defineProperty(textarea, 'value', {
        configurable: true,
        get: () => editor.getValue(),
        set: (next) => {
            const text = next == null ? '' : String(next);
            if (text === editor.getValue()) {
                return;
            }
            editor.setValue(text);
        }
    });

    // Replay edits as an `input` event so the listeners already bound to the
    // textareas -- live preview here, draft autosave in dweb.js -- still fire.
    // Not while Local AI writes into a pane: then the preview catches up
    // now and then, and the draft keeps the page as it was until the pane is
    // done.
    editor.on('change', () => {
        if (liveWriters) {
            previewSoon();
            return;
        }
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    return editor;
}

// Panes Local AI is writing into right now.
let liveWriters = 0;
let previewTimer = null;
// How often the preview is drawn while a pane is written.
const LIVE_PREVIEW_MS = 600;

function previewSoon() {
    if (previewTimer) {
        return;
    }
    previewTimer = setTimeout(() => {
        previewTimer = null;
        update();
    }, LIVE_PREVIEW_MS);
}

// A page Local AI wrote shows still until the person clicks Run: no script
// runs in it, and it loads nothing from other servers. The model may follow
// words from a web page that came in with AI memory, or answer on another
// device, and over WebRTC a script reaches any server it names, which no
// Content-Security-Policy stops. Run draws the page as the preview always
// has, and the person's own edits after that stay live. Live, the frame has
// the sandbox index.html gives it.
const LIVE_SANDBOX = iframe.getAttribute('sandbox');
export const STILL_SANDBOX = '';
export const STILL_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";
let still = false;

export function isStill() {
    return still;
}

// Still or live from the next redraw on.
export function stillPage(on = true) {
    still = !!on;
    showRun();
}

// Run shows while the page is still and Local AI is not writing it.
function showRun() {
    if (runButton) {
        runButton.hidden = !still || liveWriters > 0;
    }
}

runButton?.addEventListener('click', () => {
    stillPage(false);
    update();
});

// A published copy of PeerPad can end up served without its lib/ folder. Leave
// the plain textareas in place in that case instead of taking the whole editor
// down with a ReferenceError.
const hasCodeMirror = typeof CodeMirror !== 'undefined';

export const editors = hasCodeMirror
    ? Object.fromEntries(
        Object.entries(EDITOR_MODES).map(([selector, mode]) => [selector, createEditor(selector, mode)])
    )
    : {};

// CodeMirror ships one palette per theme, but Peersky restyles the page under
// us. Pick the palette from how light the resolved text colour is, which reads
// correctly on every browser theme including the transparent one.
function syncEditorContrast() {
    const color = getComputedStyle(document.body).color;
    const channels = color.match(/[\d.]+/g);
    if (!channels) {
        return;
    }
    const [r, g, b] = channels.slice(0, 3).map(Number);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    document.documentElement.dataset.cmContrast = luminance > 0.5 ? 'dark' : 'light';
}

if (hasCodeMirror) {
    syncEditorContrast();
    new MutationObserver(syncEditorContrast).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
    });
} else {
    console.warn('[codeEditor] CodeMirror did not load; falling back to plain textareas.');
}

// Local AI writing into a pane as the words come. The pane is read
// only meanwhile, and its undo history gets one step for all of it: from
// what it held before to what it holds at the end. What it writes shows
// still.
//   show(text)    the answer so far
//   finish(text)  the whole answer, as one edit
//   revert()      the pane as it was, still or live as it was
//   leave()       the pane as it is now, as when Clear emptied it
export function livePane(selector) {
    const textarea = $(selector);
    const editor = editors[selector];
    const doc = editor ? editor.getDoc() : null;
    const before = textarea.value;
    const history = doc ? doc.getHistory() : null;
    const wasReadOnly = editor ? editor.getOption('readOnly') : textarea.readOnly;
    const wasStill = still;
    let shown = before;
    let open = true;
    liveWriters += 1;
    showRun();
    if (editor) {
        editor.setOption('readOnly', true);
    } else {
        textarea.readOnly = true;
    }

    // The pane follows the words down only while it is at its end, so it can
    // be scrolled up and read meanwhile.
    function show(text) {
        // The pane keeps "\n" alone, so compare like with like.
        text = String(text).replace(/\r\n?/g, '\n');
        if (!open || text === shown) {
            return;
        }
        stillPage();
        if (!editor) {
            textarea.value = text;
            shown = text;
            previewSoon();
            return;
        }
        const info = editor.getScrollInfo();
        const atEnd = info.top + info.clientHeight >= info.height - 24;
        editor.operation(() => {
            if (shown !== before && text.startsWith(shown) && doc.getValue() === shown) {
                doc.replaceRange(text.slice(shown.length), doc.posFromIndex(shown.length));
            } else {
                doc.setValue(text);
            }
        });
        shown = text;
        if (atEnd) {
            editor.scrollTo(null, editor.getScrollInfo().height);
        }
    }

    function close() {
        if (!open) {
            return false;
        }
        open = false;
        liveWriters = Math.max(0, liveWriters - 1);
        showRun();
        if (editor) {
            editor.setOption('readOnly', wasReadOnly);
        } else {
            textarea.readOnly = wasReadOnly;
        }
        return true;
    }

    // Back to before without a trace in the history, then the new text as
    // one change, which Cmd+Z takes back.
    function finish(text) {
        if (!open) {
            return;
        }
        stillPage();
        if (editor) {
            const scroll = editor.getScrollInfo();
            editor.operation(() => {
                doc.setValue(before);
                doc.setHistory(history);
            });
            close();
            doc.setValue(text);
            editor.scrollTo(scroll.left, scroll.top);
        } else {
            close();
            textarea.value = text;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    function revert() {
        if (!open) {
            return;
        }
        if (editor) {
            editor.operation(() => {
                doc.setValue(before);
                doc.setHistory(history);
            });
        } else {
            textarea.value = before;
        }
        close();
        stillPage(wasStill);
        update();
    }

    function leave() {
        if (close()) {
            update();
        }
    }

    return { show, finish, revert, leave };
}

// Attach event listeners directly using the $ selector function
[$('#htmlCode'), $('#javascriptCode'), $('#cssCode')].forEach(element => {
    element.addEventListener('input', () => update());
});

// CSS for published files: default white background, black text
export let basicCSS = `
    body {
        font-size: 1.2rem;
        margin: 0;
        padding: 0;
        background: #FFFFFF;
        color: #000000;
    }
`;

// CSS for iframe preview: Use current theme colors
function getPreviewCSS() {
    const computedStyle = getComputedStyle(document.documentElement);
    const bgColor = computedStyle.getPropertyValue('--browser-theme-background').trim();
    const textColor = computedStyle.getPropertyValue('--browser-theme-text-color').trim();
    
    return `
        :root {
            --browser-theme-background: ${bgColor};
            --browser-theme-text-color: ${textColor};
        }
        body {
            font-size: 1.2rem;
            margin: 0;
            padding: 0;
            background: var(--browser-theme-background);
            color: var(--browser-theme-text-color);
        }
    `;
}

// A page as the preview draws it, using the theme's colours. History draws
// its pages with it too, still. Still, the policy comes before anything of
// the page's own, and none of it is a <link> (share.js).
export function previewDocument({ html = '', css = '', js = '' } = {}, { still = false } = {}) {
    const policy = still ? `<meta http-equiv="Content-Security-Policy" content="${STILL_CSP}">` : '';
    const own = still ? inertLinks : String;
    return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="utf-8">
        ${policy}
        <script>${STORAGE_SHIM}</script>
        <style>${getPreviewCSS()}</style>
        <style>${own(css)}</style>
    </head>
    <body>
        ${own(html)}
        ${scriptFor(own(js))}
    </body>
    </html>
    `;
}

// Function for live rendering
export function update() {
    let htmlCode = $('#htmlCode').value;
    let cssCode = $('#cssCode').value;
    let javascriptCode = $('#javascriptCode').value;
    const iframeContent = previewDocument({ html: htmlCode, css: cssCode, js: javascriptCode }, { still });

    keepFocus();
    // A sandbox holds from the frame's next load, which the srcdoc below starts.
    iframe.setAttribute('sandbox', still ? STILL_SANDBOX : LIVE_SANDBOX);
    // srcdoc rather than document.write. write() reuses the preview's existing
    // window, so a top-level const, let or class from the previous keystroke is
    // still bound and the next rebuild dies on "already been declared" -- which
    // silently froze the preview for anyone not writing var. A srcdoc
    // navigation hands the preview a fresh global every time, and clears any
    // timers the last version left running.
    iframe.srcdoc = iframeContent;
}

// A page in the preview that focuses something as it loads took the focus
// from the pane or the prompt being typed in, at every redraw, and with Local
// AI writing that is every moment. It goes back where it was.
function keepFocus() {
    const had = document.activeElement;
    if (!had || had === iframe || had === document.body) {
        return;
    }
    const giveBack = () => {
        if (document.activeElement === iframe && had.isConnected) {
            had.focus({ preventScroll: true });
        }
    };
    iframe.addEventListener('load', () => {
        giveBack();
        setTimeout(giveBack, 250);
    }, { once: true });
}

// Show or hide the loading spinner
export function showSpinner(show) {
    backdrop.style.display = show ? 'block' : 'none';
    loadingSpinner.style.display = show ? 'block' : 'none';
}