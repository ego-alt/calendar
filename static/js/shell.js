/* App-shell controller: the bottom bar swaps between the Calendar and Stats
   in-page (no full reload) and keeps /stats as a real URL via the History API. */
(function () {
    const bar = document.getElementById("tmux");
    if (!bar) return;
    const byId = (id) => document.getElementById(id);
    const tabs = Array.from(bar.querySelectorAll(".tmux-win[data-view]"));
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
        statsYear = periods()[periods().indexOf(statsYear) - Number(b.dataset.statsStep)];
        loadStats();
    }));
    async function loadStats() {
        const year = statsYear;
        const status = byId("statsStatus");
        const say = (html, isError) => { status.innerHTML = html; status.classList.toggle("failed", isError); status.hidden = false; };
        renderStatsTitle();
        try {
            await read("/stats/data" + (year ? `?year=${year}` : ""), (data) => {
                statsYears = data.years;
                renderStatsTitle();
                renderStats(data);
            }, { wanted: () => year === statsYear, waiting: () => say("Loading your stats…", false) });
        } catch (error) {
            say(failed(error, "stats-retry"), true);   // the error line carries its own "!"
            status.querySelector(".retry-btn").onclick = loadStats;
        }
    }

    const PATHS = { calendar: "/", stats: "/stats" };

    let current = null;
    function setView(view, { push = true } = {}) {
        if (view === current) return;
        current = view;
        // The floating overlays close on leaving, and the day panel with them.
        // The context pane (year / diary / search) stays as it was for coming back.
        floating.forEach(([isOpen, close]) => { if (isOpen()) close(); });
        document.getElementById("sidebar")?.classList.remove("active");
        document.body.classList.toggle("view-calendar", view === "calendar");
        document.body.classList.toggle("view-stats", view === "stats");
        // month / stats light up here; the drawers' toggles are
        // lit by updateTmux.
        tabs.forEach((t) => t.classList.toggle("active", t.dataset.view === view));
        updateTmux();
        if (view === "stats") loadStats();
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
    const floating = [   // topmost first: [is it open?, close it]
        [() => !byId("confirmModal").hidden, () => byId("confirmCancel").click()],
        [() => !byId("keysModal").hidden, () => { byId("keysModal").hidden = true; }],
        [() => byId("viewer").classList.contains("open"), () => closeViewer()],
        [() => byId("actionSheet").classList.contains("open"), () => closeActionSheet()],
    ];
    const layers = [
        ...floating,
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
        const view = e.state?.view || (viewInAddress() === "stats" ? "stats" : "calendar");
        setView(view, { push: false });
    });

    /** What a link straight to a view opens: "stats", "search" or "". */
    function viewInAddress() { return location.pathname.slice(appUrl("/").length).replace(/\/+$/, ""); }

    const opened = viewInAddress();
    setView(opened === "stats" ? "stats" : "calendar", { push: false });
    if (opened === "search") {
        history.replaceState({ view: "calendar" }, "", appUrl("/"));
        openPane("search");
    }

    // Back in the app: what changed elsewhere meanwhile, and the right "today".
    document.addEventListener("visibilitychange", () => {
        if (document.hidden || !window.SIGNED_IN) return;
        if (isoFromDate(new Date()) !== isoFromDate(TODAY) && !entryForm) location.reload();
        else updateCalendarView();
    });
})();
