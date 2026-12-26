/* What the views read and save. Every answer is kept on the device, so a view
 * draws from the last one straight away, then once more if the server's is
 * different; offline, the last one stays. */
const DATA_CACHE = 'calendar-data';
const dataCache = 'caches' in window ? caches.open(DATA_CACHE).catch(() => null) : null;
const kept = new Map();     // path → the answer's text; every draw gets its own copy
const asking = new Map();   // reads on their way, so two views share one
const saves = new Set();    // changes on their way to the server
let saveCount = 0;

/** fetch → { text, data }, throwing an Error whose message can be shown to the user. */
async function ask(path, { method = 'GET', json, form } = {}) {
    let response, text;
    try {
        response = await fetch(appUrl(path), {
            method,
            headers: json ? { 'Content-Type': 'application/json' } : {},
            body: json ? JSON.stringify(json) : form,
        });
        text = await response.text();
    } catch (_) {
        throw Object.assign(new Error("Couldn't reach the calendar. Check your connection."), { short: 'offline' });
    }
    if (response.status === 401) {
        await forget();
        throw Object.assign(new Error("You've been signed out. Sign in again, then save; your text is kept."), { short: 'signed out', status: 401 });
    }
    let data = {};
    try { data = JSON.parse(text); } catch (_) { /* not JSON */ }
    if (!response.ok || data.status === 'error') {
        throw Object.assign(new Error(data.message || `Something went wrong (${response.status}). Try again.`), { status: response.status, data });
    }
    return { text, data };
}

/** One request, straight to the server. */
async function api(path, options = {}) {
    const answer = ask(path, options);
    if (!options.method) return (await answer).data;
    if (options.form) {   // uploads are long: reads don't wait, they ask again after
        try { return (await answer).data; } finally { saveCount++; }
    }
    saveCount++;
    saves.add(answer);
    try { return (await answer).data; } finally { saves.delete(answer); }
}

function askOnce(path) {
    const key = `${saveCount} ${path}`;
    if (!asking.has(key)) asking.set(key, ask(path).finally(() => asking.delete(key)));
    return asking.get(key);
}

/** Draws `path` from the kept answer (unless `fresh`), then from the server's if
 *  that's different. `waiting` runs if there's nothing to draw for a moment, and
 *  nothing is drawn once it isn't `wanted`. Fails only when there was nothing
 *  to draw, or you're signed out. */
async function read(path, draw, { fresh = false, wanted = () => true, waiting = () => {} } = {}) {
    const slow = setTimeout(() => { if (wanted()) waiting(); }, 150);
    const show = (text) => { clearTimeout(slow); if (wanted()) draw(JSON.parse(text)); };
    try {
        const known = await recall(path);
        if (known && !fresh) show(known);
        let answer, asked;
        try {
            do {   // never an answer from before a save
                await Promise.allSettled(saves);
                asked = saveCount;
                answer = await askOnce(path);
            } while (asked !== saveCount);
        } catch (error) {
            if (error.status !== 401 && ((known && !fresh) || !wanted())) return;
            throw error;
        }
        if (known && JSON.parse(known).user !== answer.data.user) {   // someone else signed in here
            await forget();
            location.reload();
            return;
        }
        if (known !== answer.text) keep(path, answer.text);
        if (known !== answer.text || fresh) show(answer.text);
    } finally {
        clearTimeout(slow);
    }
}

/** Has `path` ready for when it's opened. */
async function warm(path) {
    if (!await recall(path)) await read(path, () => {}).catch(() => {});
}

async function recall(path) {
    if (!kept.has(path)) {
        const saved = await (await dataCache)?.match(appUrl(path));
        if (!saved) return undefined;
        kept.set(path, await saved.text());
    }
    return kept.get(path);
}

async function keep(path, text) {
    kept.set(path, text);
    await (await dataCache)?.put(appUrl(path), new Response(text)).catch(() => {});
}

/** Signed out: nothing stays on the device, and the next visit asks the server. */
async function forget() {
    kept.clear();
    if (!('caches' in window)) return;
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('calendar-')).map((name) => caches.delete(name)));
}

/** Puts `html` in `el` unless it's there already. */
function setHtml(el, html) {
    if (el.drawn === html) return;
    el.drawn = html;
    el.innerHTML = html;
}

// ---------- the app itself, kept on the device (sw.js) ----------

if ('serviceWorker' in navigator && window.SIGNED_IN) {
    const updating = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        // A new version, and nothing touched yet: show it now.
        if (updating && !navigator.userActivation?.hasBeenActive) location.reload();
    });
    window.addEventListener('load', () => {
        navigator.serviceWorker.register(appUrl('/sw.js'), { scope: appUrl('/') })
            .catch((err) => console.warn('Service worker registration failed:', err));
    });
}
