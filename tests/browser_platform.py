"""Loopback regression checks for the static application and optional Flask app."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
import time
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
    expect(page.locator("#training-timer")).to_have_text("دون مؤقت")
    expect(page.locator("#training-untimed")).to_be_disabled()
    expect(page.locator("#training-extend")).to_be_disabled()
    for expected in (0, 0, 0):
        page.locator("#training-choices button").nth(expected).click()
        page.locator("#training-next").click()
    expect(page.locator("#training-round")).to_have_text("أتممت الجولة")

    games.get_by_role("button", name="التحدي الأسبوعي").click()
    expect(page.locator("#training-round")).to_contain_text("1 من 3")
    expect(page.locator("#training-choices button")).to_have_count(3)


@contextmanager
def no_scan_requests(page):
    """Detect browser-side requests initiated by a URL analysis action."""
    requests = []
    sockets = []
    popups = []

    def record_request(request):
        if request.url.startswith(("http://", "https://")):
            requests.append((request.method, request.url))

    def record_socket(socket):
        sockets.append(socket.url)

    def record_popup(popup):
        popups.append(popup.url)

    page.on("request", record_request)
    page.on("websocket", record_socket)
    page.on("popup", record_popup)
    try:
        yield
        assert not requests and not sockets and not popups, (requests, sockets, popups)
    finally:
        page.remove_listener("request", record_request)
        page.remove_listener("websocket", record_socket)
        page.remove_listener("popup", record_popup)


def check_first_visit(page):
    assert page.evaluate("typeof Chart === 'undefined'")
    # The restored introduction precedes the scanner on narrow screens.
    expect(page.locator("#welcome-title")).to_be_visible()
    scan_entry = page.locator('.hero-actions a[href="#link-check"]')
    expect(scan_entry).to_be_visible()
    scan_entry.click()
    expect(page.locator("#scan-title")).to_be_in_viewport()
    expect(page.locator("#urlInput")).to_be_in_viewport()
    page.evaluate("window.scrollTo(0, 0)")
    expect(page.locator("#checkLinkBtn")).to_be_enabled()
    assert page.locator("#link-check").count() == 1

    menu = page.locator("#site-menu-toggle")
    if menu.is_visible():
        expect(page.locator("#site-navigation")).to_be_hidden()
        menu.click()
        expect(menu).to_have_attribute("aria-expanded", "true")
        expect(page.locator("#site-navigation")).to_be_visible()
        menu.press("Escape")
        expect(menu).to_be_focused()
        expect(page.locator("#site-navigation")).to_be_hidden()

    page.locator("#start-tour").click()
    expect(page.locator("#welcome-tour")).to_be_visible()
    expect(page.locator("#tour-title")).to_be_focused()
    page.locator("#tour-next").click()
    page.locator("#tour-back").click()
    expect(page.locator("#tour-position")).to_contain_text("1 من 3")
    page.locator("#tour-next").click()
    page.locator("#tour-next").click()
    page.locator("#tour-next").click()
    expect(page.locator("#welcome-tour")).to_be_hidden()
    expect(page.locator("#urlInput")).to_be_focused()

    page.evaluate("""Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: {readText: () => Promise.reject(new Error('not allowed'))}
    })""")
    page.locator("#primaryPasteBtn").click()
    expect(page.locator("#primaryPasteStatus")).to_contain_text("الصق الرابط يدوياً")
    expect(page.locator("#urlInput")).to_be_focused()
    with no_scan_requests(page):
        check_local_url_verdicts(page)


def check_local_url_verdicts(page):
    page.locator("#urlInput").fill("https://example.org/info")
    page.locator("#checkLinkBtn").click()
    link_result = page.locator("#linkResult")
    expect(link_result).to_contain_text("قد يفوّت الفحص")
    expect(link_result).to_contain_text("تحليل بنية الرابط على جهازك")
    expect(link_result).to_contain_text("لم تُفحص السمعة الخارجية")
    expect(link_result).to_contain_text("لم يُتحقق من الوصول إلى الموقع")
    expect(link_result).to_contain_text("لم يُفحص محتوى الصفحة")
    expect(link_result).to_contain_text("لم تُفعّل قائمة مؤشرات التهديد")
    expect(link_result.locator(".badge-risk")).to_have_class("badge-risk")
    expect(link_result.get_by_role("heading", name="لا تظهر مؤشرات واضحة")).to_be_visible()
    expect(link_result).to_contain_text("لم نجد مؤشرات كافية على الاحتيال، لكن هذه النتيجة لا تعني أن الرابط آمن.")
    expect(link_result).to_contain_text("لا تتوفر أدلة كافية للحكم")
    expect(link_result.locator("progress")).to_have_count(0)
    expect(link_result).not_to_contain_text("درجة الاشتباه")
    expect(link_result.get_by_role("button", name="اسمع النتيجة")).to_be_visible()
    expect(link_result.get_by_role("link", name="خطوات التحقق")).to_have_attribute("href", "#what-to-do")
    expect(link_result.get_by_role("link", name="خدمة «تحقق» الرسمية")).to_have_attribute(
        "href", "https://nca.gov.sa/ar/cyber-awareness/awareness-campaigns/tahqaq/")
    details = link_result.locator(".risk-disclosure")
    assert details.get_attribute("open") is None
    details.locator("summary").click()
    expect(details.get_by_text("اسم نطاق الموقع example.org")).to_be_visible()
    expect(link_result.locator(".link-identity")).to_have_text("النطاق القابل للتسجيل example.org")
    page.locator("#clearLinkBtn").click()
    expect(page.locator("#urlInput")).to_have_value("")
    expect(page.locator("#linkResult")).not_to_contain_text("example.org")
    expect(page.locator("#clearLinkBtn")).to_be_disabled()

    for url, badge_class, title in (
        ("https://192.0.2.8/", "badge-risk", "لا تظهر مؤشرات واضحة"),
        ("http://example.org/payment/confirm", "badge-risk risk-med", "يحتاج إلى تحقق"),
        ("https://absher.example/#/login", "badge-risk risk-med", "يحتاج إلى تحقق"),
        ("https://fixture@portal.example/", "badge-risk risk-high", "اشتباه مرتفع"),
        ("https://bit.ly/demo-only", "badge-risk risk-unverified", "تعذّر التحقق"),
        ("hxxps://example.org/", "badge-risk", "تعذّر التقييم"),
    ):
        page.locator("#urlInput").fill(url)
        page.locator("#checkLinkBtn").click()
        expect(link_result.get_by_role("heading", name=title)).to_have_class(badge_class)
        expect(link_result.locator("progress")).to_have_count(0)
        expect(link_result).not_to_contain_text("درجة الاشتباه")
        expect(link_result).not_to_contain_text("fixture")

    official_host = "pti.saso.gov.sa"
    authority = "الفحص الفني الدوري للمركبات"
    identity = link_result.locator(".link-identity")
    for url, status_text in (
        (f"https://{official_host}/", "يطابق اسم نطاق الموقع اسم نطاق رسميًا"),
        (f"https://training-fixture.{official_host}/", "هذا نطاق فرعي غير موثّق"),
        (f"https://{official_host}.training-fixture.example/", "النطاق الفعلي مختلف"),
    ):
        page.locator("#urlInput").fill(url)
        page.locator("#checkLinkBtn").click()
        expect(identity).to_contain_text(f"الجهة التي يوحي بها الرابط: {authority}")
        expect(identity).to_contain_text(f"اسم النطاق الرسمي المدرج {official_host}")
        expect(identity).to_contain_text(status_text)
        expect(identity.locator("time")).to_have_attribute("datetime", "2026-12-13")
        expect(identity.get_by_role("link")).to_have_count(0)
        expect(link_result.locator("progress")).to_have_count(0)
    expect(link_result.get_by_role("heading", name="اشتباه مرتفع")).to_be_visible()
    details.locator("summary").click()
    expect(details.get_by_text("مصدر التوثيق", exact=False)).to_be_visible()
    expect(details.locator(".link-host a")).to_have_count(0)

    trusted_heading = page.evaluate("""async () => {
      const url = 'https://confirmed-threat.example/';
      const now = Date.UTC(2026, 11, 13);
      const digest = await LinkIntelligence.digestLinkKey(url);
      const record = LinkIntelligence.openSnapshot({schemaVersion: 1, source: 'ui-fixture', revision: '1',
        license: 'CC0-1.0', scope: 'test', generatedAt: '2026-12-12T00:00:00Z',
        expiresAt: '2026-12-14T00:00:00Z', hashes: [digest]}, {now, allowTest: true});
      const result = LinkScanner.inspectUrl(url);
      const snapshot = await record.lookup(url);
      const verdict = LinkIntelligence.combineEvidence(result, {url, snapshot, allowTest: true});
      const fixture = document.createElement('div');
      renderLinkVerdict(fixture, result, verdict);
      return fixture.querySelector('h3')?.dataset.spokenLabel;
    }""")
    assert trusted_heading == "تهديد معروف", trusted_heading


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


def check_theme_accessibility(browser, site, profile, axe_source):
    for theme in ("light", "dark"):
        # The white appearance must remain consistent with dark system preference.
        with browser.new_context(**profile, reduced_motion="reduce", color_scheme=theme) as context:
            context.route(lambda url: not url.startswith(site), lambda route: route.abort())
            page = context.new_page()
            page.goto(site, wait_until="load")
            expect(page.locator("html")).to_have_attribute("data-theme", "light")
            for section in ("body", ".experience-hero", ".message-section", "#training", ".community-section", ".response-section", ".initiative-section", ".top-utility-bar"):
                background = page.locator(section).first.evaluate("(node) => getComputedStyle(node).backgroundColor")
                assert background == "rgb(255, 255, 255)", (theme, section, background)
            page.evaluate("document.fonts.ready")
            page.locator("#urlInput").fill("https://entry.example/check")
            page.locator("#checkLinkBtn").click()
            expect(page.locator("#linkResult")).to_contain_text("لا تتوفر أدلة كافية للحكم")
            clear_link = page.locator("#clearLinkBtn")
            expect(clear_link).to_be_visible()
            assert clear_link.evaluate("(button) => getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)'")
            page.evaluate(axe_source)
            findings = page.evaluate("""async () => {
                const result = await axe.run({runOnly: {
                    type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
                }});
                return result.violations.map(({id, nodes}) => [id, nodes.map(({target, failureSummary}) => ({target, failureSummary}))]);
            }""")
            assert not findings, (theme, findings)


def check_page(browser, site, profile, use_flask):
    context = browser.new_context(**profile, reduced_motion="reduce", color_scheme="light")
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
    page.on("request", lambda request: api_requests.append((request.method, request.url)) if "/api/" in request.url else None)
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
        check_first_visit(page)
        expect(page.locator(".brand-title")).to_have_text("لاتنخدع")
        expect(page.locator(".brand>.brand-badge")).to_have_count(0)
        assert page.locator(".brand-title").evaluate("node => node.childElementCount === 0")
        expect(page.locator(".brand-title")).to_have_css("color", "rgb(16, 75, 57)")
        expect(page.locator(".brand-sub")).to_have_css("color", "rgb(118, 80, 30)")
        assert page.locator(".brand-title").evaluate("""node => {
          const accent = getComputedStyle(node, '::after');
          return accent.position === 'absolute' && parseFloat(accent.blockSize) > 0;
        }""")
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        expect(page.locator('#studies a[data-web-route]')).to_have_attribute('href',
            'https://nca.gov.sa/ar/cyber-awareness/awareness-campaigns/tahqaq/')
        expect(page.locator('#what-to-do a[data-web-label]')).to_have_attribute('href',
            'https://apps.apple.com/sa/app/id1085635249')
        expect(page.locator("[data-theme-toggle]")).to_have_count(0)
        page.locator("#seniorToggle").click()
        expect(page.locator("#seniorToggle")).to_have_attribute("aria-pressed", "true")
        page.locator("#highContrastBtn").click()
        expect(page.locator("#highContrastBtn")).to_have_attribute("aria-pressed", "true")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        page.locator("#highContrastBtn").click()
        page.locator("#seniorToggle").click()

        with no_scan_requests(page):
            page.locator("#simpleScanInput").fill("https://entry.example/path?sample=value")
            page.locator("#simpleScanBtn").click()
            expect(page.locator("#simpleScanResult")).to_contain_text("لا تتوفر أدلة كافية للحكم")
            expect(page.locator("#linkResult")).not_to_contain_text("sample=value")
            chat = page.locator("#linkResult a[href*='wa.me']").get_attribute("href")
            assert "entry.example" in chat and "sample" not in chat
            page.locator("#urlInput").fill("ftp://entry.example")
            page.locator("#checkLinkBtn").click()
            expect(page.locator("#linkResult")).to_contain_text("تعذّر")

        page.locator("#messageInput").fill("<b>نص تدريبي</b> طلب عاجل لتحديث بيانات الحساب وإرسال رمز التحقق.")
        page.locator("#analyzeMsgBtn").click()
        expect(page.locator("#msgResult mark").first).to_be_visible()
        expect(page.locator("#msgResult .highlighted-preview b")).to_have_count(0)
        expect(page.locator("#msgResult .highlighted-preview")).to_contain_text("<b>نص تدريبي</b>")
        page.locator("#clearMsgBtn").click()
        expect(page.locator("#messageInput")).to_have_value("")

        page.evaluate("Object.defineProperty(window, 'Worker', {value: undefined, configurable: true})")
        page.locator("#messageInput").fill("تذكير بموعدك في المكان المعتاد.")
        page.locator("#analyzeMsgBtn").click()
        expect(page.locator("#msgResult .badge-risk")).to_have_class("badge-risk risk-low")
        expect(page.locator("#msgResult")).to_contain_text("تحقّق من المصدر")
        expect(page.locator("#msgResult progress")).to_have_count(0)
        expect(page.locator("#msgResult .badge-risk")).to_have_css("color", "rgb(48, 60, 84)")
        page.locator("#clearMsgBtn").click()

        page.locator("#messageInput").fill("ورد في المثال هذا العنوان: https://bit.ly/demo-only")
        page.locator("#analyzeMsgBtn").click()
        expect(page.locator("#msgResult .badge-risk")).to_contain_text("تعذّر التحقق")
        expect(page.locator("#msgResult progress")).to_have_count(0)
        expect(page.locator("#msgResult .highlighted-preview a")).to_have_count(0)
        page.locator("#clearMsgBtn").click()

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
        expect(page.locator("#saveStatus")).to_contain_text(
            "حُفظت درجات التقييم القبلي والبعدي والمتابعة " + ("في خادم التقييم" if use_flask else "في هذا المتصفح")
        )
        page.locator("#impactChart").scroll_into_view_if_needed()
        expect(page.locator("#impactChart")).to_have_attribute("data-ready", "true", timeout=15_000)
        expected_api_requests = {
            ("GET", site + "api/metrics"), ("POST", site + "api/assessments"),
        } if use_flask else set()
        assert set(api_requests) == expected_api_requests, api_requests

        page.locator("#ambassador-passport").check()
        expect(page.locator("#ambassador-progress")).to_contain_text("1 من 4")
        check_study(page)
        check_training(page)

        assert not errors, errors
        assert not outside, outside
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    finally:
        context.close()


def check_load_fallbacks(browser, site):
    with browser.new_context(service_workers='block') as context:
        page = context.new_page()
        def slow_style(route):
            time.sleep(0.25)
            route.continue_()
        page.route(lambda url: urlsplit(url).path.endswith('/styles.css'), slow_style)
        page.goto(site, wait_until='load')
        expect(page.locator('#site-load-note')).to_be_hidden()
        expect(page.locator('#scan-title')).to_be_visible()

    with browser.new_context(service_workers='block') as context:
        page = context.new_page()
        page.route(lambda url: urlsplit(url).path.endswith('.css'), lambda route: route.abort())
        page.goto(site, wait_until='load')
        expect(page.locator('#site-load-note')).to_contain_text('تعذّر تحميل بعض ملفات التنسيق')
        assert page.locator('body').evaluate("body => parseFloat(getComputedStyle(body).lineHeight) > 20")
        assert page.locator('main .container').first.evaluate("node => parseFloat(getComputedStyle(node).marginInlineStart) > 0")
        page.locator('#urlInput').fill('https://example.org/')
        page.locator('#checkLinkBtn').click()
        expect(page.locator('#metaHost')).to_have_text('example.org')

    with browser.new_context(service_workers='block') as context:
        page = context.new_page()
        page.route(lambda url: urlsplit(url).path.endswith('/app.js'), lambda route: route.abort())
        page.goto(site, wait_until='load')
        expect(page.locator('#site-load-note')).to_contain_text('تعذّر تحميل أداة فحص الروابط')
        expect(page.locator('#policy-title')).to_be_visible()

    with browser.new_context(java_script_enabled=False, service_workers='block',
                             viewport={'width': 390, 'height': 844}) as context:
        page = context.new_page()
        page.goto(site, wait_until='load')
        notice = page.locator('#link-check noscript .status-note')
        expect(notice).to_be_visible()
        expect(notice).to_contain_text('تحتاج أدوات الفحص والتدريب إلى تشغيل JavaScript.')
        expect(page.locator('#site-menu-toggle')).to_be_hidden()
        links = page.locator('#site-navigation a')
        expect(links).to_have_count(6)
        for link in links.all():
            expect(link).to_be_visible()
        page.locator('#site-navigation a[href="#analyzer"]').click()
        expect(page).to_have_url(site + '#analyzer')
        expect(page.locator('#message-title')).to_be_in_viewport()


def check_impact_timeouts(browser, site):
    # GitHub Pages uses local storage. Exercise the optional remote-study UI with loopback-only routes.
    html = (ROOT / 'index.html').read_text(encoding='utf-8').replace(
        '</head>', '<meta name="impact-api" content="enabled" /></head>'
    )
    with browser.new_context(service_workers='block') as context:
        page = context.new_page()
        pending = []
        page.route(site, lambda route: route.fulfill(content_type='text/html; charset=utf-8', body=html))
        page.route(site + 'api/impact/**', lambda route: pending.append(route))
        page.clock.install()
        with page.expect_request(site + 'api/impact/metrics'):
            page.goto(site, wait_until='domcontentloaded')
        dashboard = page.locator('#impact-dashboard-status')
        expect(dashboard).to_have_text('بانتظار تحميل النتائج.')

        page.locator('#impact-new-code').click()
        code = page.locator('#impact-code').input_value()
        assert len(code) >= 24
        page.locator('#impact-consent').check()
        for index in (1, 2, 3):
            page.locator(f'#impact-behavior-{index}').select_option(index=1)
        submit = page.locator('#impact-assessment-submit')
        with page.expect_request(site + 'api/impact/stage') as outgoing:
            submit.click()
        assert code not in outgoing.value.post_data
        expect(submit).to_be_disabled()

        page.clock.fast_forward(9_000)
        expect(dashboard).to_contain_text('تعذّر الاتصال بخادم الدراسة')
        expect(page.locator('#impact-export')).to_be_disabled()
        expect(page.locator('#impact-assessment-status')).to_contain_text('قد يكون الخادم قد حفظها')
        expect(submit).to_be_enabled()
        expect(page.locator('#impact-code')).to_have_value(code)
        assert [route.request.method for route in pending] == ['GET', 'POST']
        for route in pending:
            route.abort()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--executable")
    parser.add_argument("--mode", choices=("static", "flask", "both"), default="both")
    parser.add_argument("--axe", help="Optional local axe.min.js input. No external browser script requests.")
    args = parser.parse_args()
    axe_source = Path(args.axe).read_text(encoding="utf-8") if args.axe else None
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
                        if axe_source:
                            check_theme_accessibility(browser, site, profile, axe_source)
                        else:
                            check_page(browser, site, profile, use_flask)
                        print(f"{args.engine} {browser.version} | {'Flask' if use_flask else 'Pages subpath'} | {name}: passed")
                    if args.engine == 'chromium' and not axe_source:
                        check_load_fallbacks(browser, site)
                        print(f"{args.engine} | {'Flask' if use_flask else 'Pages subpath'} | delayed and missing assets: passed")
                        if not use_flask:
                            check_impact_timeouts(browser, site)
                            print(f'{args.engine} | impact server timeouts: passed')


if __name__ == "__main__":
    main()
