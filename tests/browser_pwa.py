"""Local Chromium checks for the installed-app path and accessibility controls."""

import argparse
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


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
  cancel: () => {},
  speak: (utterance) => window.mockSpoken.push(utterance)
}});
window.SpeechSynthesisUtterance = class {
  constructor(text) { this.text = text; }
};
window.SpeechRecognition = class {
  constructor() { window.mockRecognition.push(this); }
  start() { this.started = true; }
  abort() { this.aborted = true; }
};
'''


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

    def do_POST(self):
        self.server.unexpected_posts.append(self.path)
        self.send_error(405)

    def log_message(self, *args):
        pass


@contextmanager
def serve_site():
    with ThreadingHTTPServer(('127.0.0.1', 0), SiteHandler) as server:
        server.unexpected_posts = []
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}{PREFIX}', server.unexpected_posts
        finally:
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
    page.locator('#highContrastBtn').click()
    expect(page.locator('#highContrastBtn')).to_have_attribute('aria-pressed', 'true')
    assert page.evaluate('document.documentElement.classList.contains("high-contrast")')
    page.locator('#highContrastBtn').click()
    expect(page.locator('#highContrastBtn')).to_have_attribute('aria-pressed', 'false')

    page.evaluate('(link) => navigator.clipboard.writeText(link)', CLIPBOARD_LINK)
    page.locator('#accessiblePasteBtn').click()
    expect(page.locator('#simpleScanResult')).to_contain_text('درجة الاشتباه')
    expect(page.locator('#metaHost')).to_have_text('example.com')
    page.locator('#readResultVoiceBtn').click()
    expect(page.locator('#resultVoiceStatus')).to_contain_text('محلياً')
    assert page.evaluate('mockSpoken.length') == 0
    page.evaluate("mockVoices.push({lang: 'ar-SA', localService: true})")
    page.locator('#resultVoiceSpeed').select_option('0.75')
    page.locator('#readResultVoiceBtn').click()
    page.locator('#repeatResultVoiceBtn').click()
    assert page.evaluate('mockSpoken.map((item) => [item.rate, item.voice.localService])') == [[0.75, True], [0.75, True]]

    assert page.evaluate('mockRecognition.length') == 0
    page.locator('#voiceCommandBtn').click()
    assert page.evaluate('mockRecognition[0].lang') == 'ar-SA'
    assert page.evaluate('mockRecognition[0].started')
    page.evaluate("mockRecognition[0].onresult({resultIndex: 0, results: [[{transcript: 'اقرأ النتيجة'}]]})")
    assert page.evaluate('mockSpoken.length') == 3
    page.locator('#voiceCommandBtn').click()
    page.locator('#voiceCommandBtn').click()
    assert page.evaluate('mockRecognition[1].aborted')
    page.locator('#voiceCommandBtn').click()
    page.evaluate("mockRecognition[2].onresult({resultIndex: 0, results: [[{transcript: 'ساعدني'}]]})")
    expect(page.locator('#response-title')).to_be_focused()
    assert page.url.endswith('#what-to-do')

    page.locator('#messageInput').fill('طلب عاجل لتحديث بيانات الحساب وإرسال رمز التحقق.')
    page.locator('#analyzeMsgBtn').click()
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
    assert page.evaluate('typeof Chart === "function"')
    page.locator('#simpleScanInput').fill('https://example.org/offline')
    page.locator('#simpleScanInput').press('Enter')
    expect(page.locator('#metaHost')).to_have_text('example.org')
    expect(page.locator('#simpleScanResult')).to_contain_text('درجة الاشتباه')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--chromium-executable')
    args = parser.parse_args()
    options = {'executable_path': args.chromium_executable} if args.chromium_executable else {}
    with serve_site() as (url, unexpected_posts), sync_playwright() as playwright:
        with playwright.chromium.launch(**options) as browser, browser.new_context(
            permissions=['clipboard-read', 'clipboard-write']
        ) as context:
            context.add_init_script(VOICE_MOCK)
            page = context.new_page()
            page.goto(url, wait_until='load')
            expect(page.locator('link[rel="manifest"]')).to_have_attribute('href', 'manifest.webmanifest')
            await_worker(page)
            check_accessibility(page)
            check_sharing_and_offline(page, context, url, unexpected_posts)
    print('Browser PWA, privacy, offline, clipboard, and accessibility checks passed.')


if __name__ == '__main__':
    main()
