"""Record a synthetic interaction journey against a loopback-only static checkout."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright


class QuietLocalHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def service_for(root):
    handler = partial(QuietLocalHandler, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            thread.join()


def journey(browser, device, site):
    context = browser.new_context(**device, reduced_motion="reduce")
    context.route(
        lambda url: not url.startswith((site, f"blob:{site}")),
        lambda route: route.abort(),
    )
    try:
        page = context.new_page()
        cdp = context.new_cdp_session(page)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
        page.add_init_script("""(() => {
            window.labInteractions = {};
            if (PerformanceObserver.supportedEntryTypes.includes('event')) {
                const observer = new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        if (!entry.interactionId) continue;
                        const previous = labInteractions[entry.interactionId] || 0;
                        labInteractions[entry.interactionId] = Math.max(previous, entry.duration);
                    }
                });
                observer.observe({type: 'event', durationThreshold: 16});
            }
        })();""")
        page.goto(site, wait_until="load")
        page.evaluate("document.fonts.ready")
        chart_before_view = page.evaluate("typeof Chart === 'function'")

        page.locator("#urlInput").fill("https://example.org/check")
        page.locator("#checkLinkBtn").click()
        page.locator("#messageInput").fill("طلب عاجل لتحديث بيانات الحساب وإرسال رمز التحقق.")
        page.locator("#analyzeMsgBtn").click()
        page.locator("#msgResult .badge-risk").wait_for()
        page.locator("#btnScam").click()
        page.locator("#training-games button").first.click()
        page.locator("#training-choices button").first.click()
        page.locator("#impactChart").scroll_into_view_if_needed()
        for _ in range(50):
            if page.evaluate("typeof Chart === 'function' && Boolean(Chart.getChart(document.getElementById('impactChart')))"):
                break
            page.wait_for_timeout(100)
        else:
            raise AssertionError("The dashboard chart did not load after entering the viewport.")
        page.wait_for_timeout(250)
        entries = page.evaluate("Object.values(labInteractions)")
        return {
            "events_at_or_above_16ms": len(entries),
            "max_observed_interaction_ms": max(entries, default=None),
            "chart_loaded_before_view": chart_before_view,
        }
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--executable")
    parser.add_argument("--runs", type=int, default=3)
    args = parser.parse_args()

    with service_for(args.root.resolve()) as url, sync_playwright() as playwright:
        device = playwright.devices["Pixel 7"].copy()
        del device["default_browser_type"]
        launch = {"executable_path": args.executable} if args.executable else {}
        with playwright.chromium.launch(**launch) as browser:
            results = [journey(browser, device, url) for _ in range(args.runs)]
            print(json.dumps({
                "browser": browser.version,
                "device_profile": "Pixel 7 (emulated)",
                "cpu_slowdown": 4,
                "network": "localhost; no network shaping in this interaction test",
                "results": results,
            }, indent=2))


if __name__ == "__main__":
    main()
