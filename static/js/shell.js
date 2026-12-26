/* App-shell controller: the bottom bar swaps between the Calendar and Stats
   in-page (no full reload), keeps /stats as a real URL via the History API, and lazy-loads the Stats data the first time it's opened. */
(function () {
    const bar = document.getElementById("tmux");
    if (!bar) return;
    const byId = (id) => document.getElementById(id);
    const tabs = Array.from(bar.querySelectorAll(".tmux-win[data-view]"));
    let statsLoaded = false;
    let statsLoading = null;

    /** Load (or reload) Stats. Anything that changes moods, markers or
     *  entries sets window.statsStale, so the next open shows fresh numbers. */
    let statsYear = null;   // null = last 12 months
    let statsYears = [];    // the years with something logged, newest first
    const periods = () => [null, ...statsYears];
    function renderStatsTitle() {
        byId("statsTitle").textContent = statsYear || "Last 12 months";
        const at = periods().indexOf(statsYear);
        document.querySelector('[data-stats-step="-1"]').disabled = at >= periods().length - 1;
        document.querySelector('[data-stats-step="1"]').disabled = at <= 0;
    }
    document.querySelectorAll("[data-stats-step]").forEach((b) => b.addEventListener("click", () => {
        loadStats({ year: periods()[periods().indexOf(statsYear) - Number(b.dataset.statsStep)] });
    }));
    function loadStats({ year } = {}) {
        const changingRange = year !== undefined && year !== statsYear;
        if (changingRange) statsYear = year;
        renderStatsTitle();
        if (statsLoaded && !window.statsStale && !changingRange) return Promise.resolve();
        if (statsLoading) return statsLoading;
        const view = document.getElementById("statsView");
        const status = document.getElementById("statsStatus");
        const firstLoad = !statsLoaded;
        if (firstLoad) { view.classList.add("st-loading"); status.classList.remove("failed"); status.textContent = "Loading your stats…"; status.hidden = false; }
        window.statsStale = false;
        statsLoading = (async () => {
            try {
                const res = await fetch(appUrl("/stats/data" + (statsYear ? `?year=${statsYear}` : "")));
                if (!res.ok) throw new Error(`stats ${res.status}`);
                const data = await res.json();
                statsYears = data.years;
                window.renderStats(data);
                renderStatsTitle();
                statsLoaded = true;
                status.hidden = true;
            } catch (e) {
                window.statsStale = true;   // try again on the next open
                console.error("Failed to load stats:", e);
                if (!statsLoaded) {
                    status.innerHTML = `<div class="error-message">Couldn't load your stats.<br>${RETRY("stats-retry")}</div>`;
                    status.classList.add("failed");   // the error line carries its own "!"
                    status.hidden = false;
                    status.querySelector(".retry-btn").onclick = () => loadStats();
                }
            } finally {
                view.classList.remove("st-loading");
                statsLoading = null;
            }
        })();
        return statsLoading;
    }

    const PATHS = { calendar: "/", stats: "/stats" };

    let current = null;
    function setView(view, { push = true } = {}) {
        if (view === current) return;
        current = view;
        // The day panel floats over the page, so it closes on leaving. The
        // context pane (year / diary / search) stays as it was for coming back.
        document.getElementById("sidebar")?.classList.remove("active");
        document.body.classList.toggle("view-calendar", view === "calendar");
        document.body.classList.toggle("view-stats", view === "stats");
        // month / stats light up here; the drawers' toggles are
        // lit by updateTmux.
        tabs.forEach((t) => t.classList.toggle("active", t.dataset.view === view));
        window.updateTmux?.();
        if (view === "stats") { fitStats(); loadStats(); }
        if (push) {
            // A panel's history entry, if one was open, becomes the view's.
            if (layerDepth) { history.replaceState({ view }, "", appUrl(PATHS[view] || "/")); layerDepth = 0; }
            else history.pushState({ view }, "", appUrl(PATHS[view] || "/"));
        }
    }

    // ---------- back closes what's open ----------
    // On a phone (and in the browser) back closes the open panel or sheet, top
    // one first, before it changes view. History keeps one entry per open
    // layer above the view's own, put back in line after every tap or key.
    const layers = [   // topmost first: [is it open?, close it]
        [() => !byId("confirmModal").hidden, () => byId("confirmCancel").click()],
        [() => !byId("keysModal").hidden, () => { byId("keysModal").hidden = true; }],
        [() => byId("viewer").classList.contains("open"), () => closeViewer()],
        [() => byId("actionSheet").classList.contains("open"), () => closeActionSheet()],
        [() => byId("sidebar").classList.contains("active"), () => closeDayPanel()],
        [() => byId("termWindow").classList.contains("pane-open"), () => closePane()],
    ];
    let layerDepth = 0, ignoredPops = 0;
    function syncLayers() {
        const open = layers.filter(([isOpen]) => isOpen()).length;
        while (layerDepth < open) history.pushState({ view: current, layer: ++layerDepth }, "");
        if (layerDepth > open) { ignoredPops++; history.go(open - layerDepth); layerDepth = open; }
    }
    ["click", "keydown", "touchend"].forEach((ev) => document.addEventListener(ev, () => setTimeout(syncLayers, 0), true));

    // On a phone, tapping the month while on it closes the year or diary over it.
    tabs.forEach((t) => t.addEventListener("click", () => {
        if (t.dataset.view === "calendar" && current === "calendar" && window.matchMedia("(max-width: 640px)").matches
            && byId("termWindow").classList.contains("pane-open")) closePane();
        setView(t.dataset.view);
    }));
    window.loadStats = loadStats;

    /** Opens a day from Stats or Search: the calendar goes to its month. */
    window.openDay = async (iso) => {
        const [y, m, d] = iso.split("-").map(Number);
        setView("calendar");
        if (viewState.year !== y || viewState.month !== m) {
            viewState.year = y;
            viewState.month = m;
            await updateCalendarView();
        }
        showSidebar(d);
    };

    // Browser back/forward closes or reopens the Stats view (once no panel is open).
    window.addEventListener("popstate", (e) => {
        if (ignoredPops) { ignoredPops--; return; }
        if (layerDepth) {   // back from an open panel: close it, stay on the view
            layerDepth--;
            layers.find(([isOpen]) => isOpen())?.[1]();
            setTimeout(syncLayers, 0);
            return;
        }
        const path = location.pathname.replace(/\/+$/, "");
        let view = "calendar";
        if (e.state && e.state.view) view = e.state.view;
        else if (path.endsWith("/stats")) view = "stats";
        setView(view, { push: false });
    });

    // Initial view comes from the server (active_view); the URL already matches.
    setView(window.INITIAL_VIEW || "calendar", { push: false });
    if (window.INITIAL_PANE) {
        history.replaceState({ view: "calendar" }, "", appUrl("/"));
        openPane(window.INITIAL_PANE);
    }

    // Warm the Stats view in the background so opening it is instant.
    if (window.SIGNED_IN) (window.requestIdleCallback || ((f) => setTimeout(f, 1200)))(() => loadStats());
})();
