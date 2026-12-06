"""Loopback regression checks for the static application and optional Flask app."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parent.parent
SUBPATH = "la--tankhade"


class QuietStaticServer(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextmanager
def local_site(use_flask):
    with tempfile.TemporaryDirectory() as directory:
        if use_flask:
            import sys

            from werkzeug.serving import WSGIRequestHandler, make_server

            sys.path.insert(0, str(ROOT))
            from app import create_app

            app = create_app({"TESTING": True, "ASSESSMENT_DATABASE": Path(directory) / "test-assessments.db"})
            class QuietFlaskServer(WSGIRequestHandler):
                def log_request(self, *args):
                    pass

            server = make_server("127.0.0.1", 0, app, threaded=True, request_handler=QuietFlaskServer)
            suffix = ""
        else:
            (Path(directory) / SUBPATH).symlink_to(ROOT, target_is_directory=True)
            server = ThreadingHTTPServer(
                ("127.0.0.1", 0), partial(QuietStaticServer, directory=directory),
            )
            suffix = SUBPATH + "/"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/{suffix}"
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


def check_training(page):
    games = page.locator("#training-games")
    expect(games.get_by_role("button")).to_have_count(6)

    games.get_by_role("button", name="اصطد العلامة").click()
    page.get_by_role("button", name="وجود شحنة تنتظرها").click()
    expect(page.locator("#training-feedback")).to_contain_text("جرّب")
    page.get_by_role("button", name="العجلة والرسوم غير المتوقعة").click()
    expect(page.locator("#training-next")).to_be_enabled()
    page.locator("#training-next").click()
    expect(page.locator("#training-round")).to_contain_text("الوظائف")

    games.get_by_role("button", name="جواز الحصانة الرقمية").click()
    for index, expected in enumerate((0, 1, 2, 0, 0), start=1):
        expect(page.locator("#training-round")).to_contain_text(f"{index} من 5")
        page.locator("#training-choices button").nth(expected).click()
        page.locator("#training-next").click()
    expect(page.locator("#training-stage")).to_contain_text("5 من 5")

    games.get_by_role("button", name="المكالمة الاحتيالية الصوتية").click()
    expect(page.locator("#training-audio")).to_be_visible()
    expect(page.locator("#training-stage")).to_contain_text("صوت قريب")
    page.locator("#training-choices button").nth(1).click()
    page.locator("#training-next").click()
    expect(page.locator("#training-round")).to_have_text("أتممت الجولة")

    games.get_by_role("button", name="بطاقات حيل المحتال").click()
    page.locator("#training-next").click()
    expect(page.locator("#training-feedback")).to_contain_text("العجلة")
    page.locator("#training-next").click()
    expect(page.locator("#training-round")).to_contain_text("الاستثمار")

    games.get_by_role("button", name="غرفة الهروب الرقمية").click()
    expect(page.locator("#training-timer")).to_be_visible()
    page.locator("#training-extend").click()
    expect(page.locator("#training-feedback")).to_contain_text("أضفنا عشر دقائق")
    page.locator("#training-untimed").click()
    expect(page.locator("#training-timer")).to_have_text("بدون مؤقت")
    for expected in (0, 0, 0):
        page.locator("#training-choices button").nth(expected).click()
        page.locator("#training-next").click()
    expect(page.locator("#training-round")).to_have_text("أتممت الجولة")

    games.get_by_role("button", name="التحدي الأسبوعي").click()
    expect(page.locator("#training-round")).to_contain_text("1 من 3")
    expect(page.locator("#training-choices button")).to_have_count(3)


def check_study(page):
    expect(page.locator("#impact-context")).to_contain_text("هذا المتصفح")
    page.locator("#impact-new-code").click()
    code = page.locator("#impact-code").input_value()
    assert len(code) >= 24
    page.locator("#impact-consent").check()
    for number in (1, 2, 3):
        page.locator(f"#impact-behavior-{number}").select_option(index=1)
    page.locator("#impact-assessment-submit").click()
    expect(page.locator("#impact-assessment-status")).to_contain_text("سُجّلت المرحلة")
    assert not page.evaluate("JSON.stringify(localStorage)").count(code)
    page.locator("#impact-needs-consent").check()
    for field in ("topic", "barrier", "format", "exposure"):
        page.locator(f"#impact-need-{field}").select_option(index=1)
    page.locator("#impact-needs-submit").click()
    expect(page.locator("#impact-needs-status")).to_contain_text("سُجّل")


def check_page(browser, site, profile, use_flask, axe_path):
    context = browser.new_context(**profile, reduced_motion="reduce")
    page = context.new_page()
    errors = []
    outside = []
    api_requests = []
    site_url = urlsplit(site)
    local_origin = f"{site_url.scheme}://{site_url.netloc}/"

    def is_external(url):
        # Local object URLs read in-memory objects and make no network requests.
        return not url.startswith((local_origin, f"blob:{local_origin}"))

    def block_external(route):
        outside.append(route.request.url)
        route.abort()

    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: api_requests.append(request.url) if "/api/" in request.url else None)
    context.route(is_external, block_external)
    try:
        page.goto(site, wait_until="load")
        page.evaluate("document.fonts.ready")
        expect(page.locator("html")).to_have_attribute("dir", "rtl")
        expect(page.get_by_role("link", name="انتقل إلى المحتوى")).to_be_attached()
        page.keyboard.press("Tab")
        expect(page.get_by_role("link", name="انتقل إلى المحتوى")).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("main")).to_be_focused()
        page.locator("#seniorToggle").click()
        expect(page.locator("#seniorToggle")).to_have_attribute("aria-pressed", "true")
        page.locator("#highContrastBtn").click()
        expect(page.locator("#highContrastBtn")).to_have_attribute("aria-pressed", "true")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        page.locator("#highContrastBtn").click()
        page.locator("#seniorToggle").click()

        page.locator("#simpleScanInput").fill("https://entry.example/path?sample=value")
        page.locator("#simpleScanBtn").click()
        expect(page.locator("#simpleScanResult")).to_contain_text("الاشتباه")
        expect(page.locator("#linkResult")).not_to_contain_text("sample=value")
        chat = page.locator("#linkResult a[href*='wa.me']").get_attribute("href")
        assert "entry.example" in chat and "sample" not in chat
        page.locator("#urlInput").fill("ftp://entry.example")
        page.locator("#checkLinkBtn").click()
        expect(page.locator("#linkResult")).to_contain_text("تعذّر")

        page.locator("#messageInput").fill("طلب عاجل لتحديث بيانات الحساب وإرسال رمز التحقق.")
        page.locator("#analyzeMsgBtn").click()
        expect(page.locator("#msgResult mark").first).to_be_visible()
        page.locator("#clearMsgBtn").click()
        expect(page.locator("#messageInput")).to_have_value("")

        page.locator("#btnScam").click()
        expect(page.locator("#roundLabel")).to_contain_text("2 من")
        for score in ("pre", "post", "retention"):
            page.locator(f"#{score}ScoreInput").fill("0")
        save_button = page.locator("#assessmentForm button")
        if use_flask:
            with page.expect_response(
                lambda response: response.url == site + "api/assessments" and response.request.method == "POST",
                timeout=15_000,
            ) as saved:
                save_button.click()
            assert saved.value.status == 201, (saved.value.status, saved.value.text())
            payload = saved.value.request.post_data_json
            assert all(payload[key] == 0 for key in ("pre_score", "post_score", "retention_score"))
        else:
            save_button.click()
        expect(page.locator("#saveStatus")).to_contain_text("بنجاح")
        assert page.evaluate("Boolean(Chart.getChart(document.getElementById('impactChart')))")
        assert bool(api_requests) == use_flask

        page.locator("#ambassador-passport").check()
        expect(page.locator("#ambassador-progress")).to_contain_text("1 من 4")
        check_study(page)
        check_training(page)

        assert not errors, errors
        assert not outside, outside
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        if axe_path:
            page.evaluate(Path(axe_path).read_text(encoding="utf-8"))
            findings = page.evaluate(
                """async () => {
                    const result = await axe.run({runOnly: {
                        type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
                    }});
                    return result.violations.map(({id, nodes}) => [id, nodes.map(node => node.target)]);
                }"""
            )
            assert not findings, findings
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--executable")
    parser.add_argument("--mode", choices=("static", "flask", "both"), default="both")
    parser.add_argument("--axe", help="Optional local axe.min.js input. No external browser script requests.")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser_type = getattr(playwright, args.engine)
        launch = {"timeout": 25_000}
        if args.executable:
            launch["executable_path"] = args.executable
        with browser_type.launch(**launch) as browser:
            # Device profiles emulate viewport, touch and UA only. They are not physical devices.
            touch = playwright.devices["iPhone 13" if args.engine == "webkit" else "Pixel 7"].copy()
            if args.engine == "firefox":
                del touch["is_mobile"]
            del touch["default_browser_type"]
            profiles = [
                ("desktop", {"viewport": {"width": 1440, "height": 1000}}),
                ("mobile emulation", touch),
            ]
            for use_flask in (False, True):
                if ((args.mode == "static" and use_flask) or (args.mode == "flask" and not use_flask)):
                    continue
                with local_site(use_flask) as site:
                    for name, profile in profiles:
                        check_page(browser, site, profile, use_flask, args.axe)
                        print(f"{args.engine} {browser.version} | {'Flask' if use_flask else 'Pages subpath'} | {name}: passed")


if __name__ == "__main__":
    main()
