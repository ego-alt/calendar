"""Tab navigation resets to the base page: switching views in shell.js closes
the floating overlays (photo viewer, action sheet) instead of leaving them to
reappear over the calendar. The page runs in homehub's headless chrome, the
same browser dadiao's page checks use."""
import subprocess
from pathlib import Path

import pytest

BROWSER = Path.home() / ".local/share/homehub/chrome-headless-shell/chrome-headless-shell"
SHELL = Path(__file__).resolve().parent.parent / "static" / "js" / "shell.js"

pytestmark = pytest.mark.skipif(not BROWSER.exists(), reason="homehub's headless chrome")

HARNESS = """<!doctype html>
<meta charset="utf-8">
<div id="tmux">
  <button class="tmux-win" data-view="calendar">calendar</button>
  <button class="tmux-win" data-view="stats">stats</button>
</div>
<h1 id="statsTitle"></h1>
<div id="statsStatus" hidden></div>
<button data-stats-step="-1"></button>
<button data-stats-step="1"></button>
<div id="sidebar"></div>
<div id="confirmModal" hidden></div>
<button id="confirmCancel"></button>
<div id="keysModal" hidden></div>
<div id="viewer" hidden></div>
<div id="actionSheet" hidden></div>
<div id="termWindow"></div>
<pre id="out"></pre>
<script>
const stub = (id) => document.getElementById(id);
window.appUrl = (p) => p;
window.read = async () => {};
window.failed = () => "failed";
window.updateTmux = () => {};
window.viewState = { year: 2026, month: 1 };
window.updateCalendarView = async () => {};
window.showSidebar = () => {};
window.SIGNED_IN = false;
window.closeDayPanel = () => stub("sidebar").classList.remove("active");
window.closePane = () => stub("termWindow").classList.remove("pane-open");
window.closeViewer = () => { stub("viewer").hidden = true; stub("viewer").classList.remove("open"); };
window.closeActionSheet = () => { stub("actionSheet").hidden = true; stub("actionSheet").classList.remove("open"); };
history.pushState = () => {};
history.replaceState = () => {};
</script>
<script>
/*SHELL*/
</script>
<script>
const results = [];
const check = (name, ok) => results.push(`${name}=${ok}`);
const clickView = (v) => document.querySelector(`.tmux-win[data-view="${v}"]`).click();
const viewer = stub("viewer"), sheet = stub("actionSheet");
viewer.hidden = false; viewer.classList.add("open");
sheet.hidden = false; sheet.classList.add("open");
clickView("stats");
check("stats view shows", document.body.classList.contains("view-stats"));
check("viewer closed on leaving", !viewer.classList.contains("open"));
check("sheet closed on leaving", !sheet.classList.contains("open"));
clickView("calendar");
check("base calendar view", document.body.classList.contains("view-calendar")
  && !viewer.classList.contains("open") && !sheet.classList.contains("open"));
stub("out").textContent = results.join("\\n");
</script>
"""


def test_tab_navigation_resets_to_the_base_page(tmp_path):
    page = tmp_path / "harness.html"
    page.write_text(HARNESS.replace("/*SHELL*/", SHELL.read_text()))
    out = subprocess.run(
        [str(BROWSER), "--headless", "--disable-gpu", "--no-sandbox",
         "--virtual-time-budget=2000", "--dump-dom", page.as_uri()],
        capture_output=True, text=True, timeout=60).stdout
    for line in ("stats view shows=true", "viewer closed on leaving=true",
                 "sheet closed on leaving=true", "base calendar view=true"):
        assert line in out, f"the page reported {line.replace('=true', '=false')}"
