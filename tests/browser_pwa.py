"""Local Chromium checks for the installed-app path and accessibility controls."""

import argparse
import re
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_platform import no_scan_requests


ROOT = Path(__file__).resolve().parents[1]
PREFIX = '/la--tankhade/'
CLIPBOARD_LINK = 'https://example.com/clip?reference=clipboard-test#example'
SHARED_LINK = 'https://example.net/share?reference=share-test#transient'
VOICE_MOCK = '''
window.mockVoices = [{lang: 'ar-SA', localService: false}];
window.mockSpoken = [];
window.mockRecognition = [];
Object.defineProperty(window, 'speechSynthesis', {value: {
  getVoices: () => window.mockVoices,
  cancel: () => { window.mockSpeechCanceled = (window.mockSpeechCanceled || 0) + 1; },
  speak: (utterance) => window.mockSpoken.push(utterance)
}});
window.SpeechSynthesisUtterance = class {
  constructor(text) { this.text = text; }
};
window.SpeechRecognition = class extends EventTarget {
  constructor() {
    super();
    window.mockRecognition.push(this);
  }
  start() { this.started = true; }
  stop() { this.stopped = true; }
  abort() { this.aborted = true; }
  emit(type, payload = {}) {
    const event = new Event(type);
    Object.assign(event, payload);
    this.dispatchEvent(event);
    this[`on${type}`]?.call(this, event);
  }
  hear(alternatives, isFinal = true) {
    const result = alternatives.map((transcript, index) => ({transcript, confidence: 0.9 - index * 0.1}));
    result.isFinal = isFinal;
    this.emit('result', {resultIndex: 0, results: [result]});
  }
};
'''


def voice_event(page, event, session=-1, **payload):
    page.evaluate("({event, session, payload}) => mockRecognition.at(session).emit(event, payload)",
                  {"event": event, "session": session, "payload": payload})


def voice_result(page, *alternatives, final=True, session=-1):
    page.evaluate("({words, final, session}) => mockRecognition.at(session).hear(words, final)",
                  {"words": list(alternatives), "final": final, "session": session})


class SiteHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.webmanifest': 'application/manifest+json'}

    def translate_path(self, path):
        url_path = urlsplit(path).path
        relative = url_path.removeprefix(PREFIX) or 'index.html'
        asset = (ROOT / relative).resolve()
        public_types = {'.html', '.css', '.js', '.woff2', '.png', '.mp3', '.webmanifest'}
        if url_path.startswith(PREFIX) and asset.is_relative_to(ROOT) and asset.suffix in public_types:
            return str(asset)
        return str(ROOT / '.missing-test-file')

    def do_GET(self):
        path = urlsplit(self.path).path
        if path in (PREFIX, PREFIX + 'index.html'):
            source = (ROOT / 'index.html').read_text(encoding='utf-8')
            source = re.sub(r'(<meta name="latenkhade-shell-version" content="|\?v=|\?site-refresh=)(\d+)',
                            lambda match: match[1] + str(int(match[2]) + self.server.release - 1), source)
            marker = f'<meta name="test-shell-release" content="{self.server.release}" />'
            if self.server.voice_enabled:
                marker += '<meta name="voice-api" content="enabled" />'
            self.send_preview(source.replace('</head>', marker + '</head>', 1), 'text/html')
        elif path == PREFIX + 'sw.js':
            source = (ROOT / 'sw.js').read_text(encoding='utf-8')
            source = re.sub(r'^const shellVersion = (\d+);$',
                            lambda match: f'const shellVersion = {int(match[1]) + self.server.release - 1};',
                            source, flags=re.MULTILINE)
            self.send_preview(source, 'application/javascript')
        elif path == self.server.failed_shell_asset:
            self.send_error(503)
        elif path == self.server.stalled_shell_asset:
            self.send_response(200)
            self.send_header('Content-Type', 'text/css')
            self.send_header('Content-Length', '20')
            self.end_headers()
            self.wfile.write(b'/*')
            self.wfile.flush()
            self.server.started_stalled_response.set()
            self.server.release_stalled_response.wait(30)
        else:
            super().do_GET()

    def send_preview(self, source, content_type):
        body = source.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', content_type + '; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.server.unexpected_posts.append(self.path)
        self.send_error(405)

    def log_message(self, *args):
        pass


@contextmanager
def serve_site(*, voice_enabled=False):
    with ThreadingHTTPServer(('127.0.0.1', 0), SiteHandler) as server:
        server.unexpected_posts = []
        server.release = 1
        server.voice_enabled = voice_enabled
        server.failed_shell_asset = ''
        server.stalled_shell_asset = ''
        server.started_stalled_response = Event()
        server.release_stalled_response = Event()
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}{PREFIX}', server
        finally:
            server.release_stalled_response.set()
            server.shutdown()
            thread.join()


def await_worker(page):
    state = page.evaluate('''async () => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && navigator.serviceWorker?.controller?.state !== 'activated') {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return navigator.serviceWorker?.controller?.state;
    }''')
    assert state == 'activated', state


def check_accessibility(page):
    page.locator('a[href="#accessibility-tools"]').first.click()
    expect(page.get_by_role('heading', name='واجهة كبار السن', level=1)).to_be_focused()
    expect(page.locator('#link-check')).to_be_hidden()
    expect(page.locator('#accessiblePasteBtn')).to_be_visible()
    assert page.locator('#accessiblePasteBtn').bounding_box()['height'] >= 60
    assert not page.evaluate('window.mockSpoken.length || window.mockRecognition.length')
    default_size = page.locator('#accessiblePasteBtn').evaluate('(node) => parseFloat(getComputedStyle(node).fontSize)')
    page.locator('#seniorTextSize').select_option('larger')
    enlarged = page.locator('#accessiblePasteBtn').evaluate('(node) => parseFloat(getComputedStyle(node).fontSize)')
    assert enlarged > default_size
    page.set_viewport_size({'width': 320, 'height': 844})
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.set_viewport_size({'width': 390, 'height': 844})
    page.locator('#seniorTextSize').select_option('large')
    expect(page.locator('html')).to_have_attribute('data-theme', 'light')
    expect(page.locator('[data-theme-toggle]')).to_have_count(0)
    page.locator('#highContrastBtn').click()
    expect(page.locator('#highContrastBtn')).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('document.documentElement.classList.contains("high-contrast")')
    page.locator('#highContrastBtn').click()
    expect(page.locator('#highContrastBtn')).to_have_attribute('aria-pressed', 'false')
    expect(page.locator('html')).to_have_attribute('data-theme', 'light')

    with no_scan_requests(page):
        page.evaluate('(link) => navigator.clipboard.writeText(link)', CLIPBOARD_LINK)
        page.locator('#accessiblePasteBtn').click()
        expect(page.locator('#simpleScanResult')).to_contain_text('لا تتوفر أدلة كافية للحكم')
        expect(page.locator('#metaHost')).to_have_text('example.com')
        expect(page.locator('#linkResult progress')).to_have_count(0)
        expect(page.locator('#linkResult')).to_contain_text('لم تُفعّل قائمة مؤشرات التهديد')
    page.locator('#readResultVoiceBtn').click()
    expect(page.locator('#resultVoiceStatus')).to_contain_text('محلياً')
    assert page.evaluate('mockSpoken.length') == 0
    page.evaluate("mockVoices.push({lang: 'ar-SA', localService: true})")
    page.locator('#resultVoiceSpeed').select_option('0.75')
    page.locator('#readResultVoiceBtn').click()
    expect(page.locator('#resultVoiceStatus')).to_contain_text('بانتظار بدء القراءة')
    page.evaluate('mockSpoken.at(-1).onstart()')
    expect(page.locator('#resultVoiceStatus')).to_contain_text('بدأت قراءة ملخّص النتيجة')
    page.locator('#repeatResultVoiceBtn').click()
    assert page.evaluate('mockSpoken.map((item) => [item.rate, item.voice.localService])') == [[0.75, True], [0.75, True]]
    spoken_url = page.evaluate('mockSpoken.at(-1).text')
    assert 'لا تظهر مؤشرات واضحة' in spoken_url
    assert 'درجة الاشتباه' not in spoken_url

    # The installed page resolves a final browser-speech result to a real local scan.
    with no_scan_requests(page):
        page.locator('#simpleScanInput').fill('https://example.org/voice-pwa')
        page.locator('#voiceCommandBtn').click()
        assert page.evaluate('mockRecognition[0].lang') == 'ar-SA'
        assert page.evaluate('mockRecognition[0].started')
        for signal in ('start', 'audiostart', 'soundstart'):
            voice_event(page, signal)
        voice_result(page, 'ابحث الرابط')
        voice_event(page, 'end')
        expect(page.locator('#voiceHeardText')).to_contain_text('ابحث الرابط')
        expect(page.locator('#metaHost')).to_have_text('example.org')
        expect(page.locator('#voiceCommandBtn')).to_have_attribute('aria-pressed', 'false')


    with no_scan_requests(page):
        page.locator('#simpleScanInput').fill('https://pti.saso.gov.sa/')
        page.locator('#simpleScanBtn').click()
        expect(page.locator('#simpleScanResult')).to_contain_text('الفحص الفني الدوري للمركبات')
        expect(page.locator('#simpleScanResult')).to_contain_text('اسم النطاق الرسمي المدرج pti.saso.gov.sa')
        page.locator('#readResultVoiceBtn').click()
        spoken_identity = page.evaluate('mockSpoken.at(-1).text')
        assert 'الفحص الفني الدوري للمركبات' in spoken_identity
        assert 'اسم النطاق الرسمي المدرج pti.saso.gov.sa' in spoken_identity
        assert 'لم تُفحص السمعة الخارجية' in spoken_identity

    page.locator('.senior-exit').click()
    expect(page.locator('#link-check')).to_be_visible()

    page.locator('#messageInput').fill('طلب عاجل لتحديث بيانات الحساب وإرسال رمز التحقق.')
    page.locator('#analyzeMsgBtn').click()
    expect(page.locator('#msgResult .badge-risk')).to_be_visible(timeout=12_000)
    page.locator('#readResultTarget').select_option('message')
    page.locator('#readResultVoiceBtn').click()
    spoken = page.evaluate('mockSpoken.at(-1).text')
    assert 'درجة الاشتباه' in spoken
    assert 'طلب عاجل لتحديث' not in spoken
    page.locator('#readResultTarget').select_option('link')


def share_link(page):
    with page.expect_navigation(wait_until='load'):
        page.evaluate('''(link) => {
          const form = document.createElement('form');
          form.method = 'POST';
          form.action = new URL('share-target', location.href);
          const input = document.createElement('input');
          input.type = 'hidden';
          input.name = 'url';
          input.value = link;
          form.append(input);
          document.body.append(form);
          form.requestSubmit();
        }''', SHARED_LINK)


def check_sharing_and_offline(page, context, url, unexpected_posts):
    share_link(page)
    expect(page.locator('#metaHost')).to_have_text('example.net')
    expect(page.locator('#linkResult')).to_contain_text('لم تُفحص السمعة الخارجية')
    expect(page.locator('#linkResult')).to_contain_text('لم تُفعّل قائمة مؤشرات التهديد')
    expect(page.locator('#linkResult progress')).to_have_count(0)
    expect(page.locator('#pwaShareStatus')).to_contain_text('وصل رابط')
    assert page.url == url, page.url
    assert not unexpected_posts, unexpected_posts
    cache_urls = page.evaluate('''async () => {
      const names = await caches.keys();
      const groups = await Promise.all(names.map(async (name) =>
        (await (await caches.open(name)).keys()).map((request) => request.url)));
      return groups.flat();
    }''')
    assert url + 'index.html' in cache_urls
    assert all(entry.startswith(url) and not any(value in entry for value in ('/api/', '?', 'share-target')) for entry in cache_urls)
    assert 'share-test' not in page.evaluate('JSON.stringify(localStorage)')
    assert 'share-test' not in page.evaluate('JSON.stringify(sessionStorage)')

    context.set_offline(True)
    page.reload(wait_until='load')
    expect(page.locator('#urlInput')).to_have_value('')
    page.locator('#impactChart').scroll_into_view_if_needed()
    assert page.evaluate('''async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && typeof Chart !== 'function') {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return typeof Chart === 'function';
    }''')
    with no_scan_requests(page):
        page.locator('#simpleScanInput').fill('https://example.org/offline')
        page.locator('#simpleScanInput').press('Enter')
        expect(page.locator('#metaHost')).to_have_text('example.org')
        expect(page.locator('#simpleScanResult')).to_contain_text('لا تتوفر أدلة كافية للحكم')
    assert page.evaluate("""async () => {
      const audio = await fetch('assets/training/call-expert.mp3', {headers: {Range: 'bytes=0-9'}});
      return audio.status === 206 && (await audio.arrayBuffer()).byteLength === 10;
    }""")


def check_update(page, context, url, server):
    context.set_offline(False)
    marker = page.locator('meta[name="test-shell-release"]')
    expect(marker).to_have_attribute('content', '1')
    page.evaluate('''async () => {
      window.installStatesForTest = [];
      const registration = await navigator.serviceWorker.getRegistration();
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker?.addEventListener('statechange', () => window.installStatesForTest.push(worker.state));
      });
    }''')
    server.release = 2
    server.failed_shell_asset = PREFIX + 'styles.css'
    page.evaluate('async () => (await navigator.serviceWorker.getRegistration()).update()')
    page.wait_for_function("() => window.installStatesForTest.includes('redundant')", timeout=15_000)
    expect(page.locator('#pwaUpdateBtn')).to_be_hidden()
    expect(marker).to_have_attribute('content', '1')
    context.set_offline(True)
    expect(page.locator('#urlInput')).to_be_visible()
    assert page.reload(wait_until='load').ok
    expect(marker).to_have_attribute('content', '1')
    context.set_offline(False)
    server.failed_shell_asset = ''
    page.evaluate('async () => (await navigator.serviceWorker.getRegistration()).update()')
    update = page.locator('#pwaUpdateBtn')
    expect(update).to_be_visible(timeout=15_000)
    expect(marker).to_have_attribute('content', '1')

    another = context.new_page()
    another.goto(url, wait_until='load')
    expect(another.locator('meta[name="test-shell-release"]')).to_have_attribute('content', '1')
    update.click()
    expect(page.locator('#pwaUpdateStatus')).to_contain_text('أغلق صفحات')
    expect(marker).to_have_attribute('content', '1')
    another.close()

    with page.expect_navigation(wait_until='load'):
        update.click()
    expect(marker).to_have_attribute('content', '2')
    expect(update).to_be_hidden()
    await_worker(page)

    page.evaluate('''async () => {
      const shell = (await caches.keys()).find((name) => name.startsWith('la-tankhade-shell:'));
      const cache = await caches.open(shell);
      await cache.delete(new URL('styles.css', location.href));
    }''')
    context.set_offline(True)
    assert page.reload(wait_until='load').status == 503
    expect(page.locator('h1')).to_have_text('لا يوجد اتصال')
    context.set_offline(False)
    expect(page.locator('a')).to_have_text('إعادة المحاولة')
    server.stalled_shell_asset = PREFIX + 'styles.css'
    try:
        # A response that sends headers but never completes is not a usable recovery.
        with page.expect_navigation(wait_until='load', timeout=12_000) as navigation:
            page.locator('a').click(timeout=12_000)
        assert navigation.value.status == 503
        assert server.started_stalled_response.is_set()
        expect(page.locator('h1')).to_have_text('لا يوجد اتصال')
    finally:
        server.stalled_shell_asset = ''
        server.release_stalled_response.set()
    with page.expect_navigation(wait_until='load'):
        page.locator('a').click()
    expect(marker).to_have_attribute('content', '2')
    context.set_offline(True)
    page.reload(wait_until='load')
    expect(marker).to_have_attribute('content', '2')
    # A cache-busted request bypasses the worker and confirms that the browser
    # network is unavailable independently of the OS connectivity hint.
    assert page.evaluate('''async () => {
      try {
        await fetch('sw.js?test-offline-recovery=1', {cache: 'no-store'});
        return false;
      } catch (_) {
        return true;
      }
    }''')
    # Chromium builds can differ on navigator.onLine after an emulated reload.
    # Exercise the UI's actual event handlers without relying on that hint.
    page.evaluate("window.dispatchEvent(new Event('offline'))")
    expect(page.locator('#pwaOfflineStatus')).to_contain_text('الاتصال منقطع')
    context.set_offline(False)
    page.evaluate("window.dispatchEvent(new Event('online'))")
    expect(page.locator('#pwaOfflineStatus')).to_have_text('')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--chromium-executable')
    args = parser.parse_args()
    options = {'executable_path': args.chromium_executable} if args.chromium_executable else {}
    with serve_site() as (url, server), sync_playwright() as playwright:
        with playwright.chromium.launch(**options) as browser, browser.new_context(
            permissions=['clipboard-read', 'clipboard-write'], color_scheme='light', viewport={'width': 390, 'height': 844}
        ) as context:
            parts = urlsplit(url)
            origin = f"{parts.scheme}://{parts.netloc}/"
            outside = []

            def block_external(route):
                outside.append(route.request.url)
                route.abort()

            context.route(lambda target: not target.startswith((origin, f"blob:{origin}")), block_external)
            context.add_init_script(VOICE_MOCK)
            page = context.new_page()
            page.goto(url, wait_until='load')
            expect(page.locator('link[rel="manifest"]')).to_have_attribute('href', 'manifest.webmanifest')
            await_worker(page)
            check_accessibility(page)
            check_sharing_and_offline(page, context, url, server.unexpected_posts)
            check_update(page, context, url, server)
            assert not outside, outside
    print('Browser senior accessibility, private share, offline recovery, and explicit update checks passed.')


if __name__ == '__main__':
    main()
