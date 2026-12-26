/* Search: the calendar's third drawer. The server reads dates, moods, people and
 * places out of what's typed (query_router.py) and ranks the rest
 * (search_index.py). Matching days are marked on the month, and one opens in the
 * day panel beside the results. Loaded after index.js, whose helpers it uses. */
let matchedDays = new Set();   // "2026-10-01", as listed

/** Marks the month's matching days while the search drawer is open. */
function markMatches() {
    const { year, month } = viewState;
    document.querySelectorAll('#viewMonth .day.current-month').forEach((cell) => {
        const iso = isoFromDate(new Date(year, month - 1, Number(cell.dataset.day)));
        cell.classList.toggle('match', isPaneOpen('search') && matchedDays.has(iso));
    });
}

(function () {
    const input = document.getElementById('searchInput');
    const resultsEl = document.getElementById('searchResults');
    const EXAMPLES = ['last month', 'great days this year', 'last weekend'];
    const HINT = `<div class="search-hint">Words, people, places, dates or moods.</div>
        ${EXAMPLES.map((q) => `<button type="button" class="link-btn search-example" data-example="${q}">${q}</button>`).join('')}`;
    let debounce;
    let lastRequest = 0;
    let limit = 20;   // grows with "Show more"

    /** Escaped, with the searched words (3+ letters) in <mark>. */
    function highlight(text) {
        const words = input.value.match(/[\p{L}\p{N}]{3,}/gu) || [];
        if (!words.length) return escapeHtml(text);
        return text.split(new RegExp(`(${words.join('|')})`, 'giu'))
            .map((part, i) => i % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join('');
    }

    function show(html, days = []) {
        resultsEl.innerHTML = html;
        matchedDays = new Set(days);
        markMatches();
    }

    async function runSearch() {
        const stamp = ++lastRequest;
        const q = input.value.trim();
        if (!q) { show(HINT); return; }
        try {
            const data = await api(`/search/data?${new URLSearchParams({ q, limit })}`);
            if (stamp === lastRequest) renderResults(data);
        } catch (error) {
            if (stamp !== lastRequest) return;
            show(`<div class="error-message">Couldn't search. ${escapeHtml(error.message)}<br>${RETRY('search-retry')}</div>`);
        }
    }

    function renderResults({ results, more, parsed }) {
        const understood = parsed.labels.join(' · ');
        const found = [`${results.length}${more ? '+' : ''} found`, understood].filter(Boolean).join('  ·  ');
        if (!results.length) {
            show(`<div class="no-events">Nothing matches${understood ? ` (${escapeHtml(understood)})` : ''}.</div>`);
            return;
        }
        const detail = (kind, text, extra = '') => text ? detailLine(kind, highlight(text), `diary-event-detail ${extra}`) : '';
        const dayOf = (r) => (r.kind === 'note' ? r.date : r.start_time).slice(0, 10);
        let last = null;
        const items = results.map((r) => {
            const iso = dayOf(r);
            const head = iso === last ? '' : dayHead(`data-date="${iso}"`, formatDate(parseLocalDateTime(`${iso} 00:00:00`)), r.mood);
            last = iso;
            return head + (r.kind === 'note' ? `<div class="diary-day-note" data-date="${iso}">${detail('notes', r.note, 'diary-event-notes')}</div>` : `
                <div class="diary-event" data-date="${iso}">
                    <div class="diary-event-time log-gutter">${gutterTime(r, iso)}</div>
                    <div class="diary-event-name">${highlight(r.name)}</div>
                    ${detail('who', r.with_who)}
                    ${detail('where', r.where)}
                    ${detail('notes', r.notes, 'diary-event-notes')}
                </div>`);
        }).join('');
        show(`<div class="search-found">${escapeHtml(found)}</div>${items}
            ${more ? '<button type="button" class="link-btn" data-act="more">Show more</button>' : ''}`, results.map(dayOf));
    }

    input.addEventListener('input', () => {
        limit = 20;
        clearTimeout(debounce);
        debounce = setTimeout(runSearch, 250);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        if (!input.value) { closePane(); return; }
        input.value = '';
        runSearch();
    });
    resultsEl.addEventListener('click', async (e) => {
        const example = e.target.closest('[data-example]');
        if (example) { input.value = example.dataset.example; runSearch(); return; }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act) {
            if (act === 'more') limit = Math.min(100, limit + 20);
            runSearch();
            return;
        }
        const iso = e.target.closest('[data-date]')?.dataset.date;
        if (iso) openDay(iso);   // shell.js
    });
    show(HINT);
})();
