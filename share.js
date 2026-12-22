// Publishing to Hyper and IPFS, and what a sandboxed preview needs. PeerPad
// uses it, and AI Chat for the sites it makes (ai-chat/site-card.js), so
// there is one way to publish: PUT through PeerSky's own hyper:// and ipfs://
// handlers, as the Hyperdrive app does. Nothing here touches a page.

// The preview is sandboxed with an origin of its own, where the browser's
// storage throws. Pages that keep things in localStorage or sessionStorage
// get a store that lasts until the next redraw instead of failing.
export const STORAGE_SHIM = `(function () {
  function store () {
    var items = new Map();
    return {
      getItem: function (k) { k = String(k); return items.has(k) ? items.get(k) : null; },
      setItem: function (k, v) { items.set(String(k), String(v)); },
      removeItem: function (k) { items.delete(String(k)); },
      clear: function () { items.clear(); },
      key: function (i) { return Array.from(items.keys())[i] ?? null; },
      get length () { return items.size; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { void window[name]; } catch (e) {
      try { Object.defineProperty(window, name, { value: store(), configurable: true }); } catch (e2) {}
    }
  });
})();`;

// A page shown still runs no script and loads nothing, but the browser
// still looks up the name in a <link rel="dns-prefetch">, which no
// Content-Security-Policy stops, and a name can carry what the page holds
// to whoever answers for it. Shown still, a page has no <link> at all.
export function inertLinks(text) {
    return String(text).replace(/<link(?=[\s/>])/gi, '<link-off');
}

// A static import or export only runs in a module. Other code stays a classic
// script, so its functions stay global for onclick="..." in the HTML.
const STATIC_MODULE = /^\s*(?:import\b\s*[\w{*'"]|export\b\s*[\w{*])/m;
export function scriptFor(js) {
    return STATIC_MODULE.test(js) ? `<script type="module">${js}</script>` : `<script>${js}</script>`;
}

const DRIVE_LOOKUP_ATTEMPTS = 3;
const DRIVE_LOOKUP_RETRY_DELAY_MS = 250;
export const DRIVE_LOOKUP_TIMEOUT_MS = 4000;
// The empty folder an IPFS upload is put into.
const IPFS_UPLOAD = 'ipfs://bafyaabakaieac/';

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Without a timeout a silent hyper node leaves the caller waiting forever,
// which is how the publish spinner ends up spinning with nothing behind it.
async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

// Resolving a named drive is the first thing that touches the hyper node, and
// the very first POST for a name it has never opened can hang or come back 500
// while the SDK is still warming up. A later POST for the same name answers
// immediately, so abandon a stalled attempt and ask again instead of failing
// the whole publish on one cold call.
export async function resolveDriveUrl(name, timeoutMs = DRIVE_LOOKUP_TIMEOUT_MS) {
    let lastError;
    for (let attempt = 1; attempt <= DRIVE_LOOKUP_ATTEMPTS; attempt += 1) {
        try {
            const response = await fetchWithTimeout(
                `hyper://localhost/?key=${encodeURIComponent(name)}`,
                { method: 'POST' },
                timeoutMs
            );
            if (!response.ok) {
                throw new Error(`Failed to generate Hyperdrive key: ${response.statusText}`);
            }
            const url = (await response.text()).trim();
            if (!url.startsWith('hyper://')) {
                throw new Error(`Invalid Hyperdrive URL received: ${url}`);
            }
            return url;
        } catch (error) {
            lastError = error;
            console.warn(`[resolveDriveUrl] Attempt ${attempt}/${DRIVE_LOOKUP_ATTEMPTS} for "${name}" failed:`, error);
            if (attempt < DRIVE_LOOKUP_ATTEMPTS) {
                await delay(DRIVE_LOOKUP_RETRY_DELAY_MS);
            }
        }
    }
    throw lastError;
}

// One lookup per drive name for the page's life, shared by callers that ask
// at once.
const drives = new Map();
function driveFor(name) {
    if (!drives.has(name)) {
        drives.set(name, resolveDriveUrl(name).catch((error) => {
            drives.delete(name);
            throw error;
        }));
    }
    return drives.get(name);
}

const pathUrl = (path) => path.split('/').map(encodeURIComponent).join('/');

async function failure(response) {
    const text = (await response.text().catch(() => '')).trim();
    return new Error(text || `${response.status} ${response.statusText}`.trim());
}

/**
 * Publishes files and gives the link to them. One file with no folder is
 * the file's own link, as PeerPad has always published. With a folder, the
 * files keep their paths inside it and the link is the folder, which opens
 * its index.html.
 * @param {object} o
 * @param {'hyper'|'ipfs'} o.protocol Anything but 'hyper' is IPFS, as PeerPad's menu has it.
 * @param {File[]} o.files Named with their paths in the folder.
 * @param {string} [o.folder] A folder name, one plain part.
 * @param {string} o.driveName The named drive a Hyper publish goes to.
 * @param {string} [o.origin] The page publishing, which IPFS names an upload by.
 * @returns {Promise<string>} The link.
 */
export async function publish({ protocol, files, folder = '', driveName, origin = '' }) {
    if (!Array.isArray(files) || files.length === 0) throw new Error('Nothing to publish.');
    if (folder && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(folder)) throw new Error('That name cannot be a folder.');
    if (protocol === 'hyper') {
        const base = (await driveFor(driveName)) + (folder ? `${encodeURIComponent(folder)}/` : '');
        // In a folder a name is a path; alone it is one name, as PeerPad's
        // title always was.
        const at = (name) => (folder ? pathUrl(name) : encodeURIComponent(name));
        for (const file of files) {
            const response = await fetch(base + at(file.name), {
                method: 'PUT',
                body: file,
                headers: { 'Content-Type': file.type || 'text/html' }
            });
            if (!response.ok) throw await failure(response);
        }
        return folder ? base : base + at(files[0].name);
    }
    const from = origin ? `?peerskyOrigin=${encodeURIComponent(origin)}` : '';
    let response;
    if (!folder && files.length === 1) {
        response = await fetch(`${IPFS_UPLOAD}${encodeURIComponent(files[0].name)}${from}`, {
            method: 'PUT',
            body: files[0],
            headers: { 'Content-Type': files[0].type || 'text/html' }
        });
    } else {
        // The upload takes the first part of each name as the folder it came
        // in, as a folder picked in the Hyperdrive app.
        const form = new FormData();
        for (const file of files) form.append('file', file, `${folder || 'site'}/${file.name}`);
        response = await fetch(`${IPFS_UPLOAD}${from}`, { method: 'PUT', body: form });
    }
    if (!response.ok) throw await failure(response);
    const link = response.headers.get('Location');
    if (!link || !link.startsWith('ipfs://')) throw new Error('IPFS gave no link.');
    return link;
}
