"""Read a synthetic bilingual screenshot through the real local OCR engine."""

import argparse
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_platform import local_site


def fixture_image(page):
    page.evaluate("""async () => {
        await document.fonts.ready;
        const fixture = document.createElement('div');
        fixture.id = 'ocr-browser-fixture';
        Object.assign(fixture.style, {
            position: 'fixed', top: '0', left: '0', width: '750px', zIndex: '1000',
            background: 'white', color: 'black', padding: '35px',
            font: '700 54px Cairo, sans-serif', textAlign: 'center', lineHeight: '1.6'
        });
        fixture.append(document.createTextNode('مرحبا بك في مركز الاختبار'));
        fixture.append(document.createElement('br'), document.createTextNode('Sample verification notice'));
        document.body.append(fixture);
    }""")
    fixture = page.locator('#ocr-browser-fixture')
    photo = fixture.screenshot(animations='disabled', scale='css')
    fixture.evaluate('(element) => element.remove()')
    return photo


def check_ocr(browser, site, *, offline=False):
    with browser.new_context(viewport={'width': 1100, 'height': 900},
                             service_workers='allow' if offline else 'block') as context:
        page = context.new_page()
        requests = []
        failures = []
        page.on('pageerror', lambda error: failures.append(str(error)))
        context.on('request', lambda request: requests.append((request.method, request.url)))
        page.goto(site, wait_until='load')
        if offline:
            assert page.evaluate("""async () => {
                const time = Date.now() + 15_000;
                while (!navigator.serviceWorker.controller && Date.now() < time) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                return Boolean(navigator.serviceWorker.controller);
            }"""), 'Service Worker never took control'
        photo = fixture_image(page)
        assert not any('/assets/ocr/' in url for _, url in requests), requests
        page.locator('#message-ocr > summary').click()
        file = page.locator('#ocr-file')
        review = page.locator('#ocr-review')
        status = page.locator('#ocr-status')
        file.set_input_files({'name': 'bad.png', 'mimeType': 'image/png', 'buffer': b'invalid image'})
        page.locator('#ocr-start').click()
        expect(status).to_contain_text('اختر صورة PNG أو JPEG صالحة')
        assert not any('/assets/ocr/' in url for _, url in requests)

        def recognize():
            file.set_input_files({'name': 'fixture.png', 'mimeType': 'image/png', 'buffer': photo})
            page.locator('#ocr-start').click()
            expect(review).to_be_visible(timeout=70_000)
            output = review.input_value().casefold()
            assert 'مركز' in output and 'sample' in output, output
            assert not file.input_value()

        recognize()
        if offline:
            cache_entries = page.evaluate("""async () => {
                const key = (await caches.keys()).find(name => name.startsWith('la-tankhade-ocr:'));
                const records = key && await (await caches.open(key)).keys();
                return records?.map(item => new URL(item.url).pathname.split('/').at(-1)).sort();
            }""")
            assert cache_entries == sorted(['tesseract.min.js', 'worker.min.js', 'tesseract-core-lstm.wasm.js',
                                            'ara.traineddata.gz', 'eng.traineddata.gz']), cache_entries
            context.set_offline(True)
            page.reload(wait_until='load')
            page.locator('#message-ocr > summary').click()
            recognize()

        review.fill('هذه صيغة مراجعة اصطناعية فقط')
        page.locator('#ocr-apply').click()
        expect(page.locator('#messageInput')).to_have_value('هذه صيغة مراجعة اصطناعية فقط')
        expect(review).to_be_hidden()
        assert not review.input_value()
        page.locator('#analyzeMsgBtn').click()
        expect(page.locator('#msgResult .badge-risk')).to_be_visible()
        assert not failures, failures
        assert all(method == 'GET' and urlsplit(url).netloc == urlsplit(site).netloc
                   for method, url in requests if url.startswith(('http://', 'https://'))), requests


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    cli.add_argument('--executable')
    cli.add_argument('--mode', choices=('static', 'flask', 'both'), default='both')
    args = cli.parse_args()
    with sync_playwright() as play, getattr(play, args.engine).launch(executable_path=args.executable) as browser:
        if args.mode in ('static', 'both'):
            with local_site(False) as site:
                check_ocr(browser, site, offline=args.engine == 'chromium')
            print(f'{args.engine}: Arabic/English OCR and reviewed handoff (Pages subpath) passed.')
        if args.mode in ('flask', 'both'):
            with local_site(True) as site:
                check_ocr(browser, site)
            print(f'{args.engine}: Arabic/English OCR under Flask worker CSP passed.')


if __name__ == '__main__':
    main()
