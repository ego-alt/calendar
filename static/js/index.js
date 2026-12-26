// Current date (fixed, doesn't change)
const TODAY = new Date();
const CURRENT_YEAR = TODAY.getFullYear();
const CURRENT_MONTH = TODAY.getMonth() + 1; // getMonth() returns 0-11
const CURRENT_DAY = TODAY.getDate();

// Stats end on today where you are, which the server learns from this cookie
// (utils.viewer_today).
document.cookie = `tz=${Intl.DateTimeFormat().resolvedOptions().timeZone}; path=/; max-age=31536000; SameSite=Lax`;

// View state (changes as user navigates)
let viewState = {
    year: CURRENT_YEAR,
    month: CURRENT_MONTH,
};

let viewToken = 0;   // latest month load; older responses are ignored
let monthData = null;    // the month on screen, as /month sent it, with its year and month
let monthError = null;   // why the month in view couldn't be loaded
const monthReady = () => monthData?.year === viewState.year && monthData.month === viewState.month;

const LOADING = '<div class="loading-indicator">Loading…</div>';
const failed = (error, act) => `<div class="error-message">${escapeHtml(error.message)}<br>${RETRY(act)}</div>`;
let currentOpenDay = null;

/** Shared by color picker UI (eye icon, options, document dismiss). */
let moodPickerSelectedDay = null;
let moodPickerMenuOpen = false;

let globalListenersAttached = false;

/** True when start ends at 00:00 and end ends at 23:59: how all-day entries are stored. */
function isAllDayEvent(event) {
    return Boolean(
        event.start_time && event.start_time.endsWith('00:00')
        && event.end_time && event.end_time.endsWith('23:59')
    );
}

/** A trip's note for one of its days: a moment of a multi-day entry named
 *  just "Day #3" (or "Half-day"), within one day. The entry already shows
 *  "day 3 of 5", so this reads as plain text under it, not a titled moment. */
function isTripDayNote(entry, moment) {
    const day = (s) => (s || '').slice(0, 10);
    return Boolean(entry.end_time) && day(entry.start_time) !== day(entry.end_time)
        && day(moment.start_time) === day(moment.end_time || moment.start_time)
        && /^(day\s*#?\s*\d+|half[- ]?day)$/i.test((moment.name || '').trim());
}

/** Parse "YYYY-MM-DD HH:MM" as a local-time Date — explicit to dodge browser parsing differences. */
function parseLocalDateTime(str) {
    const [datePart, timePart] = str.split(' ');
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm] = (timePart || '00:00').split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm);
}

/** The month's days an entry covers. */
function daysCovered(event, year, month) {
    const first = isoFromDate(new Date(year, month - 1, 1)), last = isoFromDate(new Date(year, month, 0));
    const start = event.start_time.slice(0, 10), end = (event.end_time || event.start_time).slice(0, 10);
    const from = start < first ? 1 : Number(start.slice(8)), to = end > last ? Number(last.slice(8)) : Number(end.slice(8));
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

/** The mosaic's depth: a folded corner that grows with how much was written
 *  that day, and a small notch when the day holds a photo or ticket. */
function dayMarks(day) {
    const iso = isoFromDate(new Date(monthData.year, monthData.month - 1, day));
    const events = monthData.byDay[day] || [];
    const moments = monthData.events.flatMap((e) => e.subevents).filter((s) => s.start_time.startsWith(iso));
    const chars = (monthData.notes[day] || '').length
        + [...events, ...moments].reduce((n, e) => n + e.name.length + (e.notes || '').length, 0);
    return (chars ? `<div class="fold fold-${chars < 280 ? 1 : chars < 1200 ? 2 : 3}" aria-hidden="true"></div>` : '')
        + (monthData.attachments[day] ? '<div class="photo-notch" aria-hidden="true"></div>' : '')
        + (monthData.marked.includes(day) ? '<div class="marker-indicator"></div>' : '');
}

// ---------- status line (desktop month view) ----------
// A vim-style line under the grid: the month in numbers, or the hovered day.

const plural = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;

function renderStatusLine(day = null) {
    if (!monthData) return;
    const { year, month, moods, byDay, notes, attachments } = monthData;
    const entries = (d) => (byDay[d] || []).length;
    const files = (d) => (attachments[d] || []).length;
    const sum = (count, of) => Object.keys(of).reduce((n, d) => n + count(d), 0);
    const bits = day ? [
        formatDate(new Date(year, month - 1, day)),
        moodByKey(moods[day])?.name || 'no mood',
        entries(day) ? plural(entries(day), 'entry', 'entries') : 'no entries',
        notes[day] && 'a note',
        files(day) && plural(files(day), 'attachment'),
    ] : [
        `${MONTH_ABBR[month - 1]} ${year}`,
        `${plural(Object.keys(moods).length, 'day')} logged`,
        plural(sum(entries, byDay), 'entry', 'entries'),
        sum(files, attachments) && plural(sum(files, attachments), 'attachment'),
    ];
    document.getElementById('statusLine').textContent = bits.filter(Boolean).join('  ·  ');
}
document.addEventListener('mouseover', (e) => {
    const cell = e.target.closest && e.target.closest('#viewMonth .day.current-month');
    renderStatusLine(cell ? Number(cell.dataset.day) : null);
});

/** Format a Date as a local "YYYY-MM-DD" ISO date string. */
function isoFromDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* One date style everywhere: "Tue 6 Oct 2026", built by hand so
 * it doesn't vary by browser locale (Chrome's en-GB says "Sept", adds commas). */
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function formatDate(d, { weekday = true, year = true } = {}) {
    return `${weekday ? WEEKDAY_ABBR[d.getDay()] + ' ' : ''}${d.getDate()} ${MONTH_ABBR[d.getMonth()]}${year ? ' ' + d.getFullYear() : ''}`;
}

/** A who / where / notes line in the logbook voice: a text mark (+ who,
 *  @ where, > notes) instead of an icon; CSS colours each kind. `html` must
 *  already be escaped. Shared by the day panel, the diary and search. */
const DETAIL_MARK = { who: '+', where: '@', notes: '>' };
function detailLine(kind, html, className) {
    return `<div class="${className} detail-${kind}"><span class="mark" aria-hidden="true">${DETAIL_MARK[kind]}</span>${html}</div>`;
}

/** Escape user-controlled strings for safe insertion into HTML template literals. */
function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

document.addEventListener('DOMContentLoaded', () => {
    setupGlobalEventListeners();
    setupMonthGrid();
    setupSwipeNavigation();
    document.addEventListener('keydown', handleKeyPress);
    setupTmux();
    layOutMonth();
    if (window.SIGNED_IN) updateCalendarView({ first: true });
    document.getElementById('firstRunBtn').addEventListener('click', async () => {
        await goToToday();
        showSidebar(CURRENT_DAY);
    });
    const keysModal = document.getElementById('keysModal');
    keysModal.addEventListener('click', (e) => { if (e.target === keysModal) keysModal.hidden = true; });
    document.getElementById('keysBtn')?.addEventListener('click', () => { keysModal.hidden = false; });
    document.getElementById('paneClose').addEventListener('click', () => closePane());
    // ‹ 2026 › in the year tab's title steps the year (the month follows).
    document.getElementById('paneTitle').addEventListener('click', (e) => {
        const b = e.target.closest('[data-nav]');
        if (b) updateYear(b.dataset.nav);
    });
});

/** The bottom bar's year / diary / search toggles open the context pane beside
 *  the month. Switching views (calendar / stats) is shell.js's job. */
function setupTmux() {
    document.querySelectorAll('.tmux-win[data-pane]').forEach((b) => {
        b.addEventListener('click', () => {
            const fromElsewhere = !document.body.classList.contains('view-calendar');
            if (fromElsewhere) document.querySelector('.tmux-win[data-view="calendar"]').click();
            if (fromElsewhere) openPane(b.dataset.pane);
            else togglePane(b.dataset.pane);
        });
    });
    updateTmux();
}

/* ---- the context pane: closed, or showing the year, the diary or search ---- */

/** Which tab the pane shows ('year' / 'diary' / 'search'), or '' when closed. */
const paneTab = () => document.getElementById('termWindow').dataset.pane || '';
const isPaneOpen = (tab) => paneTab() === tab;

function openPane(tab) {
    // A phone has room for one drawer: the year or diary takes the day's place.
    if (window.innerWidth <= 640 && document.getElementById('sidebar').classList.contains('active')) dismissSidebar();
    const win = document.getElementById('termWindow');
    win.dataset.pane = tab;
    win.classList.add('pane-open');
    document.getElementById('yearView').hidden = tab !== 'year';
    document.getElementById('diaryView').hidden = tab !== 'diary';
    document.getElementById('searchView').hidden = tab !== 'search';
    if (tab === 'year') {
        loadYearView();
        document.getElementById('yearView').scrollTop = 0;   // January first
    } else if (tab === 'diary') {
        renderPaneTitle();
        drawDiary();
    } else {
        renderPaneTitle();
        document.getElementById('searchInput').focus();
    }
    markMatches();   // search.js
    updateTmux();
}

function closePane() {
    const win = document.getElementById('termWindow');
    delete win.dataset.pane;
    win.classList.remove('pane-open');
    markMatches();
    updateTmux();
}

/** y / d: open that tab, switch to it, or close it if it's the one showing. */
function togglePane(tab) {
    if (isPaneOpen(tab)) closePane();
    else openPane(tab);
}

/** The pane's own title: ‹ 2026 › for the year, the month for the diary, or Search. */
function renderPaneTitle() {
    const title = document.getElementById('paneTitle');
    if (isPaneOpen('year')) {
        title.innerHTML = `<button type="button" class="drawer-step" data-nav="prev" aria-label="Previous year">‹</button><span class="pane-year">${viewState.year}</span><button type="button" class="drawer-step" data-nav="next" aria-label="Next year">›</button>`;
    } else if (isPaneOpen('search')) {
        title.innerHTML = '<span class="pane-month">Search</span>';
    } else if (isPaneOpen('diary')) {
        title.innerHTML = `<span class="pane-month">${MONTH_ABBR[viewState.month - 1]} ${viewState.year}</span>`;
    } else {
        title.textContent = '';
    }
}

/** Light up the bottom bar's year / diary toggles for the open tab. */
function updateTmux() {
    const calendar = document.body.classList.contains('view-calendar');
    document.querySelectorAll('.tmux-win[data-pane]').forEach((b) => {
        const on = calendar && isPaneOpen(b.dataset.pane);
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
    });
}

/** Jump every view back to today. */
async function goToToday() {
    viewState.year = CURRENT_YEAR;
    viewState.month = CURRENT_MONTH;
    await updateCalendarView();
}

/** Document-level and static-DOM listeners — call once. */
function setupGlobalEventListeners() {
    if (globalListenersAttached) return;
    globalListenersAttached = true;

    const colorPicker = document.getElementById('colorPicker');

    document.querySelectorAll('.color-option').forEach(option => {
        option.addEventListener('click', () => {
            if (!moodPickerSelectedDay) return;
            const day = Number(moodPickerSelectedDay.dataset.day);
            const key = option.dataset.mood === 'clear' ? null : option.dataset.mood;
            colorPicker.style.display = 'none';
            moodPickerMenuOpen = false;
            moodPickerSelectedDay = null;
            setDayMood(viewState.year, viewState.month, day, key);   // day.js
        });
    });

    document.addEventListener('click', (event) => {
        // A tap inside the panel that re-rendered it (mood chip, Cancel, …) has
        // a target that's no longer in the page; that's not a tap outside.
        if (!event.target.isConnected) return;
        const sidebar = document.getElementById('sidebar');
        const colorPickerEl = document.getElementById('colorPicker');

        const t = event.target;
        // The quick mood picker closes on any tap elsewhere.
        if (!t.closest('#colorPicker, .eye-icon')) {
            colorPickerEl.style.display = 'none';
            moodPickerMenuOpen = false;
            moodPickerSelectedDay = null;
        }
        // The day panel closes on a tap outside it, unless that tap opens a
        // day (a month cell), lands in the context drawer, or is on our own overlays.
        const keepsPanel = t.closest(
            '#sidebar, #contextPane, #colorPicker, .day, .eye-icon, .tmux-win[data-pane], #confirmModal, #toasts, #actionSheet, #viewer, #keysModal, #keysBtn'
        );
        // The Year / Diary drawer closes the same way, but stays while you open
        // days on the month or work in the day panel.
        const keepsPane = t.closest(
            // (clicks on the Stats page don't count: it's hidden there)
            '#contextPane, #sidebar, #colorPicker, .day, .eye-icon, .tmux, #statsView, #confirmModal, #toasts, #actionSheet, #viewer, #keysModal'
        );
        if (!keepsPane && paneTab()) closePane();
        if (!keepsPanel && sidebar.classList.contains('active')) {
            sidebar.classList.remove('active');
            if (window.innerWidth <= 640) sidebar.style.height = '';
            // Any half-written entry is kept as a draft (see day.js) and comes
            // back when this day is opened again.
            closeEntryForm();
        }
    });

    // Signed out, the sign-in card *is* the page (it can't be dismissed).
    document.querySelector('.login-content').addEventListener('click', (e) => {
        e.stopPropagation();
    });

    if (window.innerWidth <= 640) {
        // Dismiss the bottom sheet by tapping the handle, or by pressing and
        // swiping down anywhere on the card. The swipe only counts when the
        // content is scrolled to the top, so it doesn't fight content scrolling.
        const sheet = document.getElementById('sidebar');
        const handle = document.querySelector('.sidebar-handle');
        handle.addEventListener('click', dismissSidebar);

        // Scrolling the sheet first grows it upwards, then it stays at its
        // tallest (a strip of the month left showing above it) and the entries
        // scroll. It never shrinks back while open; closing resets it.
        const SHEET_GAP = 16;   // px of the month kept visible above the tallest sheet
        sheet.addEventListener('scroll', () => {
            if (!sheet.classList.contains('active')) return;
            const bar = document.querySelector('.tmux')?.offsetHeight || 0;
            const tallest = window.innerHeight - bar - SHEET_GAP;
            const now = sheet.getBoundingClientRect().height;
            if (now >= tallest) return;
            sheet.style.height = `${Math.min(tallest, now + sheet.scrollTop)}px`;
        }, { passive: true });

        let startY = null, atTop = false;
        sheet.addEventListener('touchstart', (e) => {
            startY = e.touches[0].clientY;
            atTop = sheet.scrollTop <= 0;
        }, { passive: true });
        sheet.addEventListener('touchend', (e) => {
            if (startY === null) return;
            const dy = e.changedTouches[0].clientY - startY;
            startY = null;
            if (atTop && dy > 60) {
                suppressClickUntil = e.timeStamp + 500;  // swallow the trailing tap
                dismissSidebar();
            }
        }, { passive: true });
    }
}

/** Slide the bottom-sheet day view back down (mobile). */
function dismissSidebar() {
    const sidebar = document.getElementById('sidebar');
    sidebar.classList.remove('active');
    sidebar.style.height = '';
}

/** The month's days: a tap opens one, Enter or Space too, a double tap marks
 *  it, and the eye (desktop) picks its mood. */
function setupMonthGrid() {
    const grid = document.getElementById('viewMonth');
    const dayAt = (e) => e.target.closest('.day.current-month');
    grid.addEventListener('click', (e) => {
        const day = dayAt(e);
        if (!day) return;
        if (e.target.closest('.eye-icon')) toggleMoodPicker(day);
        else showSidebar(Number(day.dataset.day));
    });
    grid.addEventListener('keydown', (e) => {
        if (e.target !== dayAt(e) || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        e.stopPropagation();
        showSidebar(Number(e.target.dataset.day));
    });
    grid.addEventListener('dblclick', (e) => {
        const day = dayAt(e);
        if (day) toggleDayMarker(viewState.year, viewState.month, Number(day.dataset.day));   // day.js
    });
}

/** A quick picker next to the day. Clearing is a visible option in it, not a
 *  second click on the icon. */
function toggleMoodPicker(day) {
    const colorPicker = document.getElementById('colorPicker');
    moodPickerMenuOpen = !(moodPickerMenuOpen && moodPickerSelectedDay === day);
    moodPickerSelectedDay = moodPickerMenuOpen ? day : null;
    colorPicker.style.display = moodPickerMenuOpen ? 'flex' : 'none';
    const rect = day.getBoundingClientRect();
    colorPicker.style.left = `${rect.left - 44}px`;
    colorPicker.style.top = `${rect.top}px`;
}

function handleKeyPress(event) {
    const tag = event.target.tagName;
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target.isContentEditable;
    if (event.metaKey || event.ctrlKey || event.altKey) return;   // leave browser shortcuts alone
    const keysSheet = document.getElementById('keysModal');

    if (event.key === 'Escape') {
        if (!keysSheet.hidden) { keysSheet.hidden = true; event.preventDefault(); return; }
        // Close the entry form but keep what was typed (it's restored next time).
        if (entryForm) {
            closeEntryForm();
            toast('Draft kept');
        } else if (document.getElementById('sidebar').classList.contains('active')) {
            dismissSidebar();
        } else if (!inInput && paneTab()) {
            closePane();
        }
        event.preventDefault();
        return;
    }
    if (inInput) return;
    if (!document.getElementById('confirmModal').hidden || !document.getElementById('viewer').hidden) return;

    if (event.key === '?') { keysSheet.hidden = !keysSheet.hidden; event.preventDefault(); return; }
    if (event.key === '/') {
        event.preventDefault();
        document.querySelector('.tmux-win[data-view="calendar"]')?.click();
        openPane('search');
        return;
    }
    if (event.key === 'm') {
        document.querySelector('.tmux-win[data-view="calendar"]')?.click();
        return;
    }
    if (event.key === 'r') {   // try again, where something didn't load
        const retry = [...document.querySelectorAll('.retry-btn')].find((b) => b.offsetParent);
        if (retry) { retry.click(); return; }
    }
    if (document.body.classList.contains('view-stats')) {
        const step = { h: -1, ArrowLeft: -1, l: 1, ArrowRight: 1 }[event.key];
        if (step) document.querySelector(`[data-stats-step="${step}"]`).click();
        return;
    }

    const panelOpen = document.getElementById('sidebar').classList.contains('active') && currentOpenDay != null;
    const moods = window.MOODS || [];
    if (/^[1-9]$/.test(event.key) && Number(event.key) <= moods.length) {
        if (!panelOpen) return;
        setDayMood(viewState.year, viewState.month, currentOpenDay, moods[Number(event.key) - 1].key);
        return;
    }
    switch (event.key) {
        case 'h': case 'ArrowLeft': updateMonth('prev'); break;
        case 'l': case 'ArrowRight': updateMonth('next'); break;
        case 'k': updateYear('prev'); break;
        case 'j': updateYear('next'); break;
        case '[': if (panelOpen) stepDay(-1); break;
        case ']': if (panelOpen) stepDay(1); break;
        case 'y': togglePane('year'); break;
        case 'd': togglePane('diary'); break;
        case 't': goToToday(); break;
        case 'x': if (panelOpen) toggleDayMarker(viewState.year, viewState.month, currentOpenDay); break;
        case 'n':
            event.preventDefault();
            if (panelOpen) { openEntryForm('new'); break; }
            // No day open: write about today.
            goToToday().then(async () => {
                await showSidebar(CURRENT_DAY);
                if (!entryForm) openEntryForm('new');
            });
            break;
        default: return;
    }
}

/** Horizontal swipes on the month mirror the h/l keys: left = next, right =
 *  prev. A detected swipe suppresses the trailing click so it doesn't also
 *  open a day. Vertical-dominant gestures are left alone so page and panel
 *  scrolling still works. */
let suppressClickUntil = 0;
function setupSwipeNavigation() {
    const surface = document.getElementById('calendarContainer');
    if (!surface) return;

    let startX = 0, startY = 0, startT = 0, tracking = false;
    surface.addEventListener('touchstart', (e) => {
        tracking = e.touches.length === 1;
        if (!tracking) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        startT = e.timeStamp;
    }, { passive: true });

    surface.addEventListener('touchend', (e) => {
        if (!tracking) return;
        tracking = false;
        const t = e.changedTouches[0];
        const dx = t.clientX - startX;
        const dy = t.clientY - startY;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && e.timeStamp - startT < 600) {
            suppressClickUntil = e.timeStamp + 500;
            updateMonth(dx < 0 ? 'next' : 'prev');
        }
    }, { passive: true });

    // Swallow the synthetic click that follows the swipe, before it reaches a day.
    document.addEventListener('click', (e) => {
        if (e.timeStamp < suppressClickUntil) {
            suppressClickUntil = 0;
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);
}

async function updateMonth(direction) {
    if (direction === 'next') {
        viewState.month++;
        if (viewState.month > 12) {
            viewState.month = 1;
            viewState.year++;
        }
    } else if (direction === 'prev') {
        viewState.month--;
        if (viewState.month < 1) {
            viewState.month = 12;
            viewState.year--;
        }
    }
    await updateCalendarView();
}

async function updateYear(direction) {
    viewState.year += direction === 'next' ? 1 : -1;
    await updateCalendarView();
}

/** Goes to the month in viewState: drawn at once if it was seen before, then
 *  again if the server has something newer. Resolves once it's on screen. Only
 *  the newest call draws, so quick key presses or swipes are never dropped.
 *  `fresh`: after a save. `first`: opening the app. */
function updateCalendarView({ fresh = false, first = false } = {}) {
    const token = ++viewToken;
    const { year, month } = viewState;
    const container = document.getElementById('calendarContainer');
    const dim = setTimeout(() => container.classList.add('loading'), 150);   // only if it's slow
    monthError = null;
    return new Promise((shown) => {
        const settle = () => {
            clearTimeout(dim);
            if (token === viewToken) container.classList.remove('loading');
            shown();
        };
        read(monthPath(year, month), (data) => {
            if (token === viewToken) drawMonth({ ...data, year, month });
            settle();
        }, { fresh }).then(() => {
            for (const step of [-1, 1]) {
                const near = new Date(year, month - 1 + step, 1);
                warm(monthPath(near.getFullYear(), near.getMonth() + 1));
            }
            warm(`/get_year?year=${year}`);
            warm('/stats/data');
        }).catch((error) => {
            if (first && error.status === 401) { location.reload(); return; }   // to the sign-in page
            if (token === viewToken) {
                monthError = error;
                if (!monthReady()) { syncPane(); syncDay(); }
                toast(`Couldn't load ${MONTH_ABBR[month - 1]} ${year}.`, {
                    error: true, action: 'Retry', onAction: () => updateCalendarView(),
                });
            }
        }).finally(settle);
    });
}
const monthPath = (year, month) => `/month?year=${year}&month=${month}`;

/** The month in view as an empty grid: six weeks from Monday. */
function layOutMonth() {
    const { year, month } = viewState;
    document.getElementById('calTitle').textContent = new Date(year, month - 1, 1)
        .toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    const today = isoFromDate(TODAY);
    const before = (new Date(year, month - 1, 1).getDay() + 6) % 7;
    const cells = Array.from({ length: 42 }, (_, i) => {
        const date = new Date(year, month - 1, i - before + 1);
        const day = date.getDate();
        if (date.getMonth() !== month - 1) return `<div class="day ${i < before ? 'prev' : 'next'}-month" data-day="${day}"></div>`;
        const iso = isoFromDate(date);
        return `<div class="day current-month${iso === today ? ' today' : iso < today ? ' past' : ''}" data-day="${day}" tabindex="0" role="button"
                     aria-label="${date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}">
                    <div class="day-marks"></div>
                    <i class="fas fa-eye eye-icon" role="button" aria-label="Set mood" title="Set mood"></i>
                </div>`;
    });
    document.getElementById('viewMonth').innerHTML = [1, 2, 3, 4, 5, 6, 0]
        .map((d) => `<div class="weekday">${WEEKDAY_ABBR[d]}</div>`).join('') + cells.join('');
}

/** Fills the grid, and brings the open drawers along. */
function drawMonth(data) {
    if (monthData?.year !== data.year || monthData.month !== data.month) layOutMonth();
    monthData = data;
    if (!data.byDay) {
        data.byDay = {};
        for (const event of data.events) {
            for (const day of daysCovered(event, data.year, data.month)) (data.byDay[day] ||= []).push(event);
        }
    }
    document.querySelectorAll('#viewMonth .day.current-month').forEach((cell) => {
        const day = Number(cell.dataset.day);
        cell.style.backgroundColor = moodByKey(data.moods[day])?.color || '';
        setHtml(cell.firstElementChild, dayMarks(day));
    });
    document.getElementById('firstRun').hidden = !data.first_run;
    renderStatusLine();
    syncPane();
    syncDay();   // day.js
}

function showLoginError(message) {
    const el = document.getElementById('loginError');
    el.textContent = message;
    el.style.display = 'block';
}

async function handleLogin(event) {
    event.preventDefault();
    
    const formData = new FormData(event.target);
    
    try {
        const response = await fetch(appUrl('/auth/login'), {
            method: 'POST',
            body: formData
        });

        const data = await response.json();

        if (response.ok) {
            location.reload();
        } else {
            showLoginError(data.error);
        }
    } catch (error) {
        console.error('Login error:', error);
        showLoginError("Couldn't reach the calendar. Check your connection.");
    }
}


/** A day's heading in the drawers: "Thu 1 Oct ──────── good ──". */
function dayHead(attrs, date, mood, marked = false) {
    return `<button type="button" class="diary-day-head" ${attrs} title="Open this day">
        <span class="diary-date">${escapeHtml(date)}</span>
        <span class="diary-rule" aria-hidden="true"></span>
        ${mood ? `<span class="diary-mood" style="--mood: ${mood.color}"><span class="mood-dot" aria-hidden="true"></span>${escapeHtml(mood.name)}</span>` : ''}
        ${marked ? '<span class="diary-marker" aria-hidden="true"></span>' : ''}
    </button>`;
}

/** The Diary: one month to read back, day by day, with each day's mood,
 *  marker, entries (with their moments) and attachments. Days that only have
 *  a mood are listed too. */
function drawDiary() {
    const content = document.getElementById('diaryContent');
    if (!monthReady()) {
        setHtml(content, monthError ? failed(monthError, 'diary-retry') : LOADING);
        return;
    }
    const { year, month, byDay, moods, marked, notes, attachments: files } = monthData;
    const days = [...new Set([byDay, moods, files, notes].flatMap(Object.keys).map(Number).concat(marked))].sort((a, b) => a - b);
    if (!days.length) {
        const monthLong = new Date(year, month - 1, 1).toLocaleDateString('en-GB', { month: 'long' });
        setHtml(content, `<div class="no-events">No entries in ${monthLong}.</div>`);
        return;
    }
    const detail = (kind, text, extra = '') =>
        text ? detailLine(kind, escapeHtml(text), `diary-event-detail ${extra}`) : '';

    // A multi-day entry is written out in full the first time it appears; on
    // its later days it's one line (with that day's moments, if any).
    const shownInFull = new Set();
    setHtml(content, days.map((day) => {
        const date = new Date(year, month - 1, day);
        const iso = isoFromDate(date);
        const entries = (byDay[day] || []).map((event) => {
            const moments = (event.subevents || []).filter((s) => s.start_time.startsWith(iso)).map((s) => isTripDayNote(event, s) ? `
                <div class="diary-subevent trip-day-note">
                    ${detail('where', s.where)}
                    ${detail('notes', s.notes, 'diary-event-notes')}
                </div>` : `
                <div class="diary-subevent">
                    <div class="diary-subevent-title">${escapeHtml(s.name)}${s.where ? `<span class="diary-subevent-content"> · ${escapeHtml(s.where)}</span>` : ''}</div>
                    ${s.notes ? `<div class="diary-subevent-content">${escapeHtml(s.notes)}</div>` : ''}
                </div>`).join('');
            if (shownInFull.has(event.id)) {
                return `
                <div class="diary-event diary-continued" data-day="${day}" role="button" tabindex="0">
                    <div class="diary-event-time log-gutter" title="${escapeHtml(entryTimeLabel(event, iso))}">${gutterTime(event, iso)}</div>
                    <div class="diary-event-name">↳ ${escapeHtml(event.name)}</div>
                    ${moments}
                </div>`;
            }
            shownInFull.add(event.id);
            return `
                <div class="diary-event" data-day="${day}" role="button" tabindex="0">
                    <div class="diary-event-time log-gutter" title="${escapeHtml(entryTimeLabel(event, iso))}">${gutterTime(event, iso)}</div>
                    ${spanLine(event)}
                    <div class="diary-event-name">${escapeHtml(event.name)}</div>
                    ${detail('who', event.with_who)}
                    ${detail('where', event.where)}
                    ${detail('notes', event.notes, 'diary-event-notes')}
                    ${moments}
                </div>`;
        }).join('');
        const fileTiles = (files[day] || []).map((a, i) => {
            const name = escapeHtml(a.caption || a.filename);
            return a.is_image
                ? `<button type="button" class="diary-file diary-file-img" data-file-day="${day}" data-file-index="${i}" title="${name}"><img src="${appUrl(`/attachments/${a.id}/thumb`)}" alt="${name}" loading="lazy"></button>`
                : `<button type="button" class="diary-file" data-file-day="${day}" data-file-index="${i}" title="${name}"><i class="fas fa-file-pdf" aria-hidden="true"></i><span>${name}</span></button>`;
        }).join('');
        return `
            <section class="diary-day">
                ${dayHead(`data-day="${day}"`, formatDayShort(date), moodByKey(moods[day]), marked.includes(day))}
                ${notes[day] ? `<div class="diary-day-note">${detail('notes', notes[day], 'diary-event-notes')}</div>` : ''}
                ${entries ? `<div class="diary-events">${entries}</div>` : ''}
                ${fileTiles ? `<div class="diary-files">${fileTiles}</div>` : ''}
            </section>`;
    }).join(''));
}

document.getElementById('diaryContent').addEventListener('click', (e) => {
    const file = e.target.closest('[data-file-day]');
    if (file) {
        openViewer(monthData.attachments[file.dataset.fileDay] || [], Number(file.dataset.fileIndex), { editable: false });
        return;
    }
    if (e.target.closest('[data-act="diary-retry"]')) { updateCalendarView(); return; }
    const dayEl = e.target.closest('[data-day]');
    if (dayEl) showSidebar(Number(dayEl.dataset.day));
});

/** Year: twelve small month grids with moods, markers and entry dots, as a
 *  navigator beside the month: tapping a month (or a day in it) takes the
 *  calendar there. */
let yearShown = null;   // the year the pane last drew
async function loadYearView() {
    const { year } = viewState;
    const content = document.getElementById('yearContent');
    renderPaneTitle();
    const slow = setTimeout(() => setHtml(content, LOADING), 150);
    try {
        await read(`/get_year?year=${year}`, (data) => {
            clearTimeout(slow);
            if (year === viewState.year) drawYear(year, data.months);
        });
    } catch (error) {
        clearTimeout(slow);
        if (year === viewState.year) setHtml(content, failed(error, 'year-retry'));
    }
}

function drawYear(year, months) {
    const weekdays = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<div class="year-weekday">${d}</div>`).join('');
    setHtml(document.getElementById('yearContent'), months.map((m) => {
        const name = new Date(year, m.month - 1, 1).toLocaleDateString('en-GB', { month: 'long' });
        const blanks = m.calendar_data.prev_days.map(() => '<div class="year-day year-prev-month"></div>').join('');
        const days = m.calendar_data.current_days.map((day) => {
            const color = m.mood_colors[day];
            const isToday = year === CURRENT_YEAR && m.month === CURRENT_MONTH && day === CURRENT_DAY;
            return `<button type="button" class="year-day year-current-month${isToday ? ' today' : ''}"
                        data-month="${m.month}" data-day="${day}" aria-label="${escapeHtml(formatDayShort(new Date(year, m.month - 1, day)))}"
                        ${color ? `style="background-color: ${color}"` : ''}>
                        ${m.days_with_events.includes(day) ? '<span class="year-dot" aria-hidden="true"></span>' : ''}
                        ${m.days_with_marker.includes(day) ? '<span class="year-marker" aria-hidden="true"></span>' : ''}
                    </button>`;
        }).join('');
        return `
            <section class="year-month" id="year-month-${m.month}" data-month="${m.month}">
                <button type="button" class="year-month-title" data-month="${m.month}">${escapeHtml(name)}</button>
                <div class="year-month-grid">${weekdays}${blanks}${days}</div>
            </section>`;
    }).join(''));
    if (yearShown !== year) document.getElementById('yearView').scrollTop = 0;   // a new year starts at January
    yearShown = year;
}

/** After the month changes, bring the open pane along. */
function syncPane() {
    renderPaneTitle();
    markMatches();
    if (isPaneOpen('diary')) drawDiary();
    if (isPaneOpen('year') && yearShown !== viewState.year) loadYearView();
}

document.getElementById('yearContent').addEventListener('click', (e) => {
    if (e.target.closest('[data-act="year-retry"]')) { loadYearView(); return; }
    const target = e.target.closest('.year-day[data-day], .year-month-title');
    if (!target) return;
    // The calendar goes to that month; a day also opens in the day panel.
    viewState.month = Number(target.dataset.month);
    updateCalendarView();
    if (target.dataset.day) showSidebar(Number(target.dataset.day));
});
