// Draws the Stats view from a get_stats_data() payload (/stats/data): the year as
// the calendar's own tiles, then what the moods add up to. Called by shell.js.
let statsShown = null;
let trendDays = 7;
let drawnNarrow = null;

function renderStats(data) {
    statsShown = data;
    const $ = (id) => document.getElementById(id);
    const { tiles } = data;
    $("statsBody").hidden = !tiles.logged;
    $("statsStatus").hidden = Boolean(tiles.logged);
    if (!tiles.logged) {
        $("statsStatus").textContent = data.year ? `No moods logged in ${data.year}.` : "Stats appear after a few days of logging.";
        return;
    }

    renderDays(data.days);
    $("statsLegend").innerHTML = (window.MOODS || []).map((m) =>
        `<span class="diary-mood" style="--mood: ${m.color}"><span class="mood-dot" aria-hidden="true"></span>${escapeHtml(m.name)}</span>`).join("");
    renderWeekdays(data);
    renderMoodWith(data.mood_with);
    showLatest();
    renderTrend();
}

function showLatest() {
    const weeks = document.getElementById("statsScroll");
    weeks.scrollLeft = weeks.scrollWidth;   // the latest in sight
}

const isNarrow = () => window.matchMedia("(max-width: 640px)").matches;

/** A column for each week, Monday at the top, with the months along it;
 *  on a phone, where the strip won't fit, the Year view's stacked mini-months. */
function renderDays(days) {
    drawnNarrow = isNarrow();
    if (drawnNarrow) return renderMonths(days);
    const dates = days.map((d) => parseLocalDateTime(`${d.d} 00:00:00`));
    const lead = (dates[0].getDay() + 6) % 7;   // days of the first week before the period starts
    const column = (i) => Math.floor((i + lead) / 7) + 2;
    const months = dates.map((date, i) => date.getDate() === 1
        ? `<span class="st-axis" style="grid-area: 1 / ${column(i)} / auto / span 4">${MONTH_ABBR[date.getMonth()]}</span>` : "");
    const weekdays = [1, 3, 5, 0].map((day) => `<span class="st-axis st-weekday" style="grid-row: ${(day + 6) % 7 + 2}">${WEEKDAY_ABBR[day]}</span>`);
    const tiles = days.map((d, i) => `<div class="st-tile" data-date="${d.d}" title="${formatDate(dates[i])} · ${d.n || "no mood"}"
        style="grid-area: ${(i + lead) % 7 + 2} / ${column(i)}${d.c ? `; background: ${d.c}` : ""}"></div>`);
    document.getElementById("statsDays").innerHTML = [...months, ...weekdays, ...tiles].join("");
}

/** The year as stacked mini-months, each labelled with its month and year. */
function renderMonths(days) {
    const months = [];
    days.forEach((d) => {
        const [year, month] = d.d.split("-").map(Number);
        const last = months[months.length - 1];
        if (last && last.year === year && last.month === month) last.days.push(d);
        else months.push({ year, month, days: [d] });
    });
    const weekdays = ["M", "T", "W", "T", "F", "S", "S"].map((w) => `<div class="year-weekday">${w}</div>`).join("");
    const blanks = '<div class="year-day year-prev-month"></div>';
    const cell = (d) => `<div class="year-day" data-date="${d.d}" data-day="${Number(d.d.slice(8))}"
        title="${formatDate(parseLocalDateTime(`${d.d} 00:00:00`))} · ${d.n || "no mood"}"
        ${d.c ? `style="background: ${d.c}"` : ""}>${d.a ? '<span class="photo-notch" aria-hidden="true"></span>' : ""}${d.m ? '<span class="year-marker" aria-hidden="true"></span>' : ""}</div>`;
    document.getElementById("statsDays").innerHTML = months.map((m) => `
        <section class="year-month">
            <div class="year-month-title">${new Date(m.year, m.month - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</div>
            <div class="year-month-grid">${weekdays}${blanks.repeat(blanksBefore(m.year, m.month))}${m.days.map(cell).join("")}</div>
        </section>`).join("");
}

function renderTrend() {
    const el = document.getElementById("trend");
    if (!statsShown?.tiles.logged || !el.clientWidth) return;   // not on screen
    const labels = statsShown.score_labels;
    const trend = rolling(statsShown.trend, trendDays);
    if (trend.filter((d) => d.v != null).length < 7) {
        el.innerHTML = '<div class="no-events">Not enough days yet.</div>';
        return;
    }
    // Drawn at the section's real width so labels stay readable on phones.
    const W = Math.max(280, Math.round(el.clientWidth)), H = W < 500 ? 150 : 170;
    // Left margin fits the widest score label, which sits flush with the section's edge.
    const css = getComputedStyle(document.documentElement);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${parseFloat(css.getPropertyValue("--text-xs")) * parseFloat(css.fontSize)}px ${css.getPropertyValue("--font-mono")}`;
    const labelW = Math.max(0, ...labels.map(s => ctx.measureText(s.name).width));
    const pad = { top: 10, right: 2, bottom: 22, left: Math.ceil(labelW) + 8 };
    const w = W - pad.left - pad.right;
    const h = H - pad.top - pad.bottom;
    const n = trend.length;
    const xAt = i => pad.left + (i / Math.max(n - 1, 1)) * w;
    const yAt = v => pad.top + h - ((v - 1) / 4) * h;

    // Runs of consecutive logged days; gaps break the line.
    const segs = [];
    let seg = [];
    trend.forEach((d, i) => {
        if (d.v == null) { if (seg.length) segs.push(seg); seg = []; }
        else seg.push([xAt(i), yAt(d.v)]);
    });
    if (seg.length) segs.push(seg);
    const pathD = segs.filter(s => s.length > 1).map(pts =>
        pts.map((p, j) => `${j === 0 ? "M" : "L"} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ")
    ).join(" ");
    // Lone logged days (gap on both sides) would be invisible as a line.
    const dots = segs.filter(s => s.length === 1).map(s =>
        `<circle cx="${s[0][0].toFixed(1)}" cy="${s[0][1].toFixed(1)}" r="1.8" class="st-tdot"/>`
    ).join("");

    // Marker days: a small red dot on the line (unlabelled, as on the calendar),
    // or at the baseline when the day has no value in this view.
    const marks = trend.map((d, i) => {
        if (!d.m) return "";
        const y = d.v != null ? yAt(d.v) : pad.top + h;
        return `<circle cx="${xAt(i).toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" class="st-tmark"></circle>`;
    }).join("");

    const grids = labels.map(s => {
        const y = yAt(s.score).toFixed(1);
        return `<line x1="${pad.left}" y1="${y}" x2="${pad.left + w}" y2="${y}" class="st-tgrid"/>
                <text x="0" y="${(+y + 4).toFixed(1)}" class="st-tlabel">${escapeHtml(s.name)}</text>`;
    }).join("");

    let lastMo = -1, nth = 0;
    const ticks = [];
    trend.forEach((d, i) => {
        const mo = new Date(d.d + "T00:00:00").getMonth();
        if (mo === lastMo) return;
        lastMo = mo;
        if (W < 500 && nth++ % 2) return;   // every other month on narrow screens
        ticks.push({ x: xAt(i), mo });
    });
    // A part-month at the start would crowd the next label.
    if (ticks.length > 1 && ticks[1].x - ticks[0].x < 36) ticks.shift();
    const xTicks = ticks.map(t =>
        `<text x="${t.x.toFixed(1)}" y="${H - 4}" class="st-tlabel">${MONTH_ABBR[t.mo]}</text>`
    ).join("");

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
        ${grids}<path d="${pathD}" class="st-tline"/>${dots}${marks}${xTicks}
    </svg>`;
}

/** Trailing average over the logged days in a window of `w` days; 1 is each day as it was. */
function rolling(series, w) {
    if (w <= 1) return series;
    return series.map((day, i) => {
        const logged = series.slice(Math.max(0, i - w + 1), i + 1).filter((d) => d.v != null);
        const v = logged.length >= Math.ceil(w / 4) ? logged.reduce((sum, d) => sum + d.v, 0) / logged.length : null;
        return { ...day, v };
    });
}

function renderWeekdays({ weekday, score_labels: labels }) {
    const score = Object.fromEntries(labels.map((l) => [l.name, l.score]));
    document.getElementById("weekdays").innerHTML = weekday.map((mix, i) => {
        const days = mix.reduce((n, s) => n + s.count, 0);
        const average = days ? (mix.reduce((n, s) => n + s.count * score[s.name], 0) / days).toFixed(1) : "–";
        return `<div class="st-row"><span class="st-axis">${WEEKDAY_ABBR[(i + 1) % 7]}</span>
            <span class="st-mix">${mix.map((s) => `<span style="flex-grow: ${s.count}; background: ${s.color}" title="${escapeHtml(s.name)} · ${s.count} of ${days} days"></span>`).join("")}</span>
            <span class="st-value">${average}</span></div>`;
    }).join("");
}

const signed = (n) => (Math.abs(n) < 0.05 ? "0.0" : `${n < 0 ? "−" : "+"}${Math.abs(n).toFixed(1)}`);

/** People and places, by how their days compare with the average day. */
function renderMoodWith({ people, places, overall }) {
    const widest = Math.max(0.5, ...[...people, ...places].map((r) => Math.abs(r.delta)));
    const section = (title, rows) => rows.length ? `<section>
        <h2 class="st-head">${title}<span class="diary-rule"></span><span class="st-note">against ${overall.toFixed(1)}</span></h2>
        ${rows.slice(0, 8).map((r) => `<div class="st-row st-row-with" title="${escapeHtml(r.name)} · ${r.avg.toFixed(1)} over ${r.days} days">
            <span class="st-name">${escapeHtml(r.name)}</span>
            <span class="st-delta"><span class="${r.delta < 0 ? "down" : "up"}" style="width: ${Math.abs(r.delta) / widest * 50}%"></span></span>
            <span class="st-value">${signed(r.delta)}</span></div>`).join("")}
    </section>` : "";
    document.getElementById("moodWith").innerHTML = section("People", people) + section("Places", places);
}

document.getElementById("statsDays").addEventListener("click", (e) => {
    const tile = e.target.closest("[data-date]");
    if (tile) openDay(tile.dataset.date);   // shell.js
});
document.getElementById("trendWin").addEventListener("click", (e) => {
    const picked = e.target.closest("[data-win]");
    if (!picked) return;
    trendDays = Number(picked.dataset.win);
    document.querySelectorAll("#trendWin [data-win]").forEach((b) => {
        b.classList.toggle("active", b === picked);
        b.setAttribute("aria-pressed", String(b === picked));
    });
    renderTrend();
});
// The trend is drawn at its section's width; the days change format with it.
let statsResizeTimer = null;
window.addEventListener("resize", () => {
    clearTimeout(statsResizeTimer);
    statsResizeTimer = setTimeout(() => {
        if (statsShown?.tiles.logged && drawnNarrow !== isNarrow()) {
            renderDays(statsShown.days);
            showLatest();
        }
        renderTrend();
    }, 200);
});
