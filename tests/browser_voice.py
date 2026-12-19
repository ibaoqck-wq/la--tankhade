"""Loopback-only browser tests with simulated recognition and synthetic audio.

The tests run in real browser engines without contacting a speech provider or
opening a physical microphone.
"""

import argparse
from array import array
import io
import math
from pathlib import Path
import tempfile
from urllib.parse import urlsplit
import wave

from playwright.sync_api import expect, sync_playwright

from browser_platform import no_scan_requests
from browser_pwa import VOICE_MOCK, serve_site, voice_event, voice_result


TEST_LINK = 'https://example.org/voice-fixture?marker=local-only#private-fragment'
IOS_BROWSER = (
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 '
    '(KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'
)
IOS_EMBEDDED = IOS_BROWSER.replace('Version/18.6 Mobile/15E148 Safari/604.1', 'Mobile/15E148 ChatGPT/1')
PRIVATE_PHRASE = 'هذه عينة محلية لا تحفظ الكلام'


def is_local_resource(url, origin):
    # WebKit also routes in-memory blob URLs for first-party training audio.
    parsed = urlsplit(url.removeprefix('blob:'))
    return parsed.scheme == 'http' and parsed.netloc == origin


def enter(page, site):
    page.goto(site, wait_until='networkidle')
    page.locator('a[href="#accessibility-tools"]').first.click()
    expect(page.get_by_role('heading', name='واجهة كبار السن', level=1)).to_be_focused()
    expect(page.locator('#voiceCommandStatus')).to_have_attribute('role', 'status')
    assert page.evaluate('mockRecognition.length') == 0
    page.evaluate("""() => {
      window.voiceTriggeredScans = 0;
      document.getElementById('checkLinkBtn').addEventListener('click', () => { window.voiceTriggeredScans += 1; });
    }""")


def press_voice(page):
    page.locator('#voiceCommandBtn').click()
    assert page.evaluate('mockRecognition.at(-1).started')
    assert page.evaluate('mockRecognition.at(-1).lang') == 'ar-SA'
    assert page.evaluate('mockRecognition.at(-1).maxAlternatives') == 1


def started(page):
    press_voice(page)
    for event in ('start', 'audiostart', 'soundstart'):
        voice_event(page, event)


def check_event_order(page):
    link = page.locator('#simpleScanInput')
    status = page.locator('#voiceCommandStatus')
    button = page.locator('#voiceCommandBtn')
    heard = page.locator('#voiceHeardText')
    link.fill(TEST_LINK)
    with no_scan_requests(page):
        press_voice(page)
        expect(status).not_to_contain_text('جارٍ الاستماع')
        voice_event(page, 'start')
        expect(status).not_to_contain_text('جارٍ الاستماع')
        voice_event(page, 'audiostart')
        expect(status).to_contain_text('الاستماع')
        voice_event(page, 'soundstart')
        voice_result(page, 'افحص الرابط', final=False)
        assert page.evaluate('voiceTriggeredScans') == 0
        voice_event(page, 'soundend')
        voice_event(page, 'audioend')
        # A final callback may follow the capture end even after a short delay.
        page.evaluate('''async () => {
          const recognizer = mockRecognition.at(-1);
          recognizer.emit('end');
          await new Promise(resolve => setTimeout(resolve, 750));
          recognizer.hear(['ابحث الرابط']);
        }''')
        expect(button).to_have_attribute('aria-pressed', 'false')
        expect(heard).to_contain_text('ابحث الرابط')
        expect(page.locator('#metaHost')).to_have_text('example.org')
        assert page.evaluate('voiceTriggeredScans') == 1
    previous = status.text_content()
    voice_event(page, 'end')
    assert status.text_content() == previous


def check_repeated_iphone_transcript(page):
    """Regress the user's exact live iPhone result: repeated scan commands."""
    link = page.locator('#simpleScanInput')
    link.fill(TEST_LINK)
    previous_scans = page.evaluate('voiceTriggeredScans')
    with no_scan_requests(page):
        started(page)
        voice_result(page, 'افحص الرابط افحص الرابط افحص الرابط ابحث الرابط')
        expect(page.locator('#voiceHeardText')).to_contain_text('افحص الرابط افحص الرابط افحص الرابط ابحث الرابط')
        expect(page.locator('#voiceCommandStatus')).to_contain_text('ظهرت نتيجة الفحص')
        expect(page.locator('#metaHost')).to_have_text('example.org')
        assert page.evaluate('voiceTriggeredScans') == previous_scans + 1

    previous_scans = page.evaluate('voiceTriggeredScans')
    with no_scan_requests(page):
        started(page)
        voice_result(page, 'افحص الرابط لا تفحص الرابط')
        expect(page.locator('#voiceCommandStatus')).to_contain_text('لم يُفهم')
        assert page.evaluate('voiceTriggeredScans') == previous_scans


def check_unsafe_results_and_missing_values(page):
    link = page.locator('#simpleScanInput')
    status = page.locator('#voiceCommandStatus')
    button = page.locator('#voiceCommandBtn')
    n = page.evaluate('voiceTriggeredScans')
    for alternatives in [
        ('افتح الرابط', 'افحص الرابط'),
        ('لا تفحص الرابط', 'ابحث الرابط'),
    ]:
        with no_scan_requests(page):
            started(page)
            voice_result(page, *alternatives)
            voice_event(page, 'end')
            expect(button).to_have_attribute('aria-pressed', 'false')
            assert page.evaluate('voiceTriggeredScans') == n
            assert page.evaluate('mockSpoken.length') == 0

    # Safari prefers its top result; lower confidence alternatives must not veto a scan.
    with no_scan_requests(page):
        started(page)
        voice_result(page, 'افحص الرابط', 'اقرأ النتيجة')
        expect(status).to_contain_text('ظهرت نتيجة الفحص')
        assert page.evaluate('voiceTriggeredScans') == n + 1
    n += 1

    with no_scan_requests(page):
        started(page)
        voice_result(page, chr(0x200f) + 'افحص الرابط' + chr(0x200e), 'افتح الرابط')
        expect(status).to_contain_text('ظهرت نتيجة الفحص')
        assert page.evaluate('voiceTriggeredScans') == n + 1
    n += 1

    page.locator('#voiceCommandText').fill('شيكي الرابط')
    page.locator('#voiceCommandRunBtn').click()
    assert page.evaluate('voiceTriggeredScans') == n + 1
    link.fill('')
    page.evaluate("document.getElementById('urlInput').value = ''")
    started(page)
    voice_result(page, 'أَفْحَصْ لِي هٰذَا الْمَوْقِعَ')
    voice_event(page, 'end')
    expect(status).to_contain_text('الصق')
    assert page.evaluate('voiceTriggeredScans') == n + 1
    page.locator('#voiceCommandText').fill('وش النتيجة؟')
    page.locator('#voiceCommandText').press('Enter')
    assert page.evaluate('mockSpoken.length') == 0
    expect(status).not_to_contain_text('نُفّذ أمر قراءة النتيجة')


def check_error_end_timeout(page):
    status = page.locator('#voiceCommandStatus')
    button = page.locator('#voiceCommandBtn')
    n = page.evaluate('voiceTriggeredScans')
    for error, explanation in (
        ('not-allowed', 'الإذن'), ('service-not-allowed', 'غير متاحة'),
        ('audio-capture', 'الميكروفون'),
        ('network', 'الاتصال'), ('language-not-supported', 'اللغة'),
        ('no-speech', 'كلام'),
    ):
        press_voice(page)
        voice_event(page, 'error', error=error)
        expect(button).to_have_attribute('aria-pressed', 'false')
        expect(status).to_contain_text(explanation)
        prior = status.text_content()
        voice_event(page, 'end')
        assert status.text_content() == prior
        assert page.evaluate('voiceTriggeredScans') == n
    started(page)
    voice_event(page, 'audioend')
    voice_event(page, 'end')
    expect(button).to_have_attribute('aria-pressed', 'false')
    expect(status).to_contain_text('عمل الميكروفون ولم ترسل خدمة التعرّف نصّاً')
    assert page.evaluate('voiceTriggeredScans') == n
    page.clock.install()
    press_voice(page)
    page.clock.fast_forward(16_000)
    expect(button).to_have_attribute('aria-pressed', 'false')
    assert page.evaluate('mockRecognition.at(-1).aborted')
    expect(status).to_contain_text('لم تبدأ خدمة')
    assert page.evaluate('voiceTriggeredScans') == n


def check_cancellation_and_diagnostics(page):
    link = page.locator('#simpleScanInput')
    button = page.locator('#voiceCommandBtn')
    link.fill(TEST_LINK)
    n = page.evaluate('voiceTriggeredScans')
    started(page)
    stale_session = page.evaluate('mockRecognition.length - 1')
    page.locator('#stopResultVoiceBtn').click()
    expect(button).to_have_attribute('aria-pressed', 'false')
    assert page.evaluate('mockRecognition.at(-1).aborted')
    started(page)
    voice_result(page, 'افحص الرابط', session=stale_session)
    assert page.evaluate('voiceTriggeredScans') == n
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}))")
    expect(button).to_have_attribute('aria-pressed', 'false')
    assert page.evaluate('mockRecognition.at(-1).aborted')
    started(page)
    page.evaluate("""() => {
      Object.defineProperty(document, 'hidden', {configurable: true, value: true});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    }""")
    expect(button).to_have_attribute('aria-pressed', 'false')
    assert page.evaluate('mockRecognition.at(-1).aborted')
    started(page)
    page.locator('.senior-exit').click()
    expect(page.locator('#link-check')).to_be_visible()
    assert page.evaluate('mockRecognition.at(-1).aborted')
    page.locator('a[href="#accessibility-tools"]').first.click()
    started(page)
    voice_result(page, PRIVATE_PHRASE)
    voice_event(page, 'end')
    expect(page.locator('#voiceHeardText')).to_contain_text(PRIVATE_PHRASE)
    debug = page.locator('#voiceDiagnostics')
    expect(debug).to_contain_text('audiostart')
    expect(debug).not_to_contain_text(PRIVATE_PHRASE)
    expect(debug).not_to_contain_text('private-fragment')
    page.evaluate('''() => {
      Object.defineProperty(navigator, 'permissions', {configurable: true, value: {
        query: async ({name}) => ({state: name === 'microphone' ? 'denied' : 'prompt'})
      }});
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
        writeText: async (text) => { window.copiedVoiceDiagnostic = text; }
      }});
    }''')
    debug.locator('summary').click()
    expect(page.locator('#voiceMicPermission')).to_have_text('مرفوض')
    page.locator('#copyVoiceDiagnosticBtn').click()
    copied = page.evaluate('copiedVoiceDiagnostic')
    assert 'audiostart' in copied and PRIVATE_PHRASE not in copied and 'private-fragment' not in copied
    stores = page.evaluate('JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])')
    assert PRIVATE_PHRASE not in stores and 'private-fragment' not in stores


def check_unsupported(browser, site, block_external):
    with browser.new_context(user_agent=IOS_EMBEDDED, service_workers='block') as context:
        context.route('**/*', block_external)
        context.add_init_script(VOICE_MOCK + '''
          window.SpeechRecognition = undefined;
          window.webkitSpeechRecognition = undefined;
        ''')
        page = context.new_page()
        enter(page, site)
        expect(page.locator('#voiceBrowserNotice')).to_be_visible()
        expect(page.locator('#voiceCommandBtn')).to_be_disabled()
        expect(page.locator('#voiceCommandText')).to_be_visible()
        page.locator('#simpleScanInput').fill(TEST_LINK)
        with no_scan_requests(page):
            page.locator('#voiceCommandText').fill('تأكد من الرابط')
            page.locator('#voiceCommandRunBtn').click()
            expect(page.locator('#metaHost')).to_have_text('example.org')
        assert page.evaluate('mockRecognition.length') == 0


def check_main_playback_and_navigation_privacy(page, site):
    page.goto(site, wait_until='networkidle')
    page.clock.install()
    link = page.locator('#urlInput')
    result = page.locator('#linkResult')
    status = result.locator('.scan-status')
    with no_scan_requests(page):
        link.fill(TEST_LINK)
        page.locator('#checkLinkBtn').click()
        page.evaluate("mockVoices = [{lang: 'ar-SA', localService: true}]")
        listen = result.get_by_role('button', name='اسمع النتيجة')
        stop = result.get_by_role('button', name='أوقف القراءة')
        listen.click()
        expect(status).to_contain_text('بانتظار بدء القراءة')
        page.evaluate('mockSpoken.at(-1).onstart()')
        expect(status).to_contain_text('تُقرأ النتيجة')
        page.evaluate('mockSpoken.at(-1).onend()')
        expect(status).to_contain_text('انتهت قراءة النتيجة')
        expect(stop).to_be_hidden()
        listen.click()
        page.clock.fast_forward(4100)
        expect(status).to_contain_text('لم تبدأ القراءة')
        page.evaluate('mockSpoken.at(-1).onstart()')
        expect(status).not_to_contain_text('تُقرأ النتيجة')
        page.locator('#messageInput').fill(PRIVATE_PHRASE)
        page.locator('#simpleScanInput').evaluate('(field, link) => { field.value = link; }', TEST_LINK)
        page.evaluate('''() => {
          Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
            readText: () => new Promise(resolve => { window.finishClipboard = resolve; })
          }});
        }''')
        page.locator('#primaryPasteBtn').click()
        page.evaluate('''(link) => {
          window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}));
          finishClipboard(link);
        }''', TEST_LINK)
        for field in (link, page.locator('#simpleScanInput'), page.locator('#messageInput')):
            expect(field).to_have_value('')
        expect(page.locator('#metaHost')).to_have_text('—')
        expect(result).not_to_contain_text('example.org')
        expect(page.locator('#primaryPasteBtn')).to_be_enabled()


def check_stalled_analyzer(browser, site, block_external):
    with browser.new_context(service_workers='block') as context:
        context.route('**/*', block_external)
        context.add_init_script("Object.defineProperty(window, 'Worker', {value: undefined})")
        page = context.new_page()
        page.goto(site, wait_until='networkidle')
        page.clock.install()
        def is_analyzer(url):
            return urlsplit(url).path.endswith('/fraud-analyzer.js')
        held = []
        page.route(is_analyzer, lambda route: held.append(route))
        page.locator('#messageInput').fill('تنبيه عاجل. أرسل رمز التحقق لتحديث حسابك.')
        analyze = page.locator('#analyzeMsgBtn')
        result = page.locator('#msgResult')
        with page.expect_request(lambda request: is_analyzer(request.url)):
            analyze.click()
        expect(analyze).to_be_disabled()
        page.clock.fast_forward(5100)
        expect(result).to_contain_text('تعذّر تحميل فاحص الرسائل')
        expect(analyze).to_be_enabled()
        if held:
            held[0].abort()
        page.unroute(is_analyzer)
        analyze.click()
        expect(result.locator('mark').first).to_be_visible()


def check_backup_capture(playwright, options):
    """Exercise real Chromium audio plumbing. The synthetic audio and reply stay on loopback."""
    with tempfile.TemporaryDirectory() as temporary, serve_site(voice_enabled=True) as (site, _):
        signal = Path(temporary) / 'synthetic.wav'
        samples = array('h', (int(1800 * math.sin(2 * math.pi * 440 * index / 16000)) for index in range(16000 * 6)))
        with wave.open(str(signal), 'wb') as recording:
            recording.setparams((1, 2, 16000, len(samples), 'NONE', 'not compressed'))
            recording.writeframes(samples.tobytes())
        options = {**options, 'args': [
            '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
            f'--use-file-for-fake-audio-capture={signal}',
        ]}
        sent = []
        outside = []
        expected_endpoint = site + 'api/voice/transcribe'
        availability = site + 'api/voice/availability'
        availability_status = 404
        checks = []
        origin = urlsplit(site).netloc

        def route_request(route):
            request = route.request
            if request.url == expected_endpoint:
                packet = request.post_data_buffer
                assert request.method == 'POST'
                assert request.headers['content-type'] == 'audio/wav'
                assert request.headers['x-voice-consent'] == '1'
                assert packet is not None and len(packet) == 160044
                with wave.open(io.BytesIO(packet)) as captured:
                    assert captured.getnchannels() == 1 and captured.getsampwidth() == 2
                    assert captured.getframerate() == 16000 and captured.getnframes() == 80000
                    assert any(captured.readframes(80000)), 'AudioWorklet submitted silent samples'
                sent.append(len(packet))
                route.fulfill(status=200, json={'text': 'افحص الرابط'})
            elif request.url == availability:
                assert request.method == 'GET' and request.post_data is None
                assert 'x-voice-consent' not in request.headers
                checks.append(availability_status)
                route.fulfill(status=availability_status)
            elif is_local_resource(request.url, origin):
                route.continue_()
            else:
                outside.append(request.url)
                route.abort()

        with playwright.chromium.launch(**options) as browser, browser.new_context(
            service_workers='block', viewport={'width': 390, 'height': 844}
        ) as context:
            context.route('**/*', route_request)
            context.add_init_script("""
              window.SpeechRecognition = undefined;
              window.webkitSpeechRecognition = undefined;
              window.backupCaptures = 0;
              window.backupTracks = [];
              const getDevice = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
              navigator.mediaDevices.getUserMedia = async (constraints) => {
                window.backupCaptures += 1;
                const stream = await getDevice(constraints);
                window.backupTracks = stream.getTracks();
                return stream;
              };
            """)
            page = context.new_page()
            page.goto(site + '#accessibility-tools', wait_until='networkidle')
            page.locator('#simpleScanInput').fill(TEST_LINK)
            entry = page.locator('#voiceBackupBtn')
            consent = page.locator('#voiceBackupConsent')
            expect(entry).to_be_hidden()
            expect(consent).to_be_hidden()
            assert checks == [404]
            assert page.evaluate('backupCaptures') == 0 and not sent
            availability_status = 204
            page.evaluate("window.dispatchEvent(new Event('online'))")
            expect(entry).to_be_visible()
            entry.click()
            expect(consent).to_be_visible()
            assert page.evaluate('backupCaptures') == 0 and not sent
            page.locator('#voiceBackupClose').click()
            expect(consent).to_be_hidden()
            assert page.evaluate('backupCaptures') == 0 and not sent
            entry.click()
            expect(consent).to_be_visible()
            page.evaluate("window.dispatchEvent(new Event('offline'))")
            expect(entry).to_be_hidden()
            expect(consent).to_be_hidden()
            assert page.evaluate('backupCaptures') == 0 and not sent
            page.evaluate("window.dispatchEvent(new Event('online'))")
            expect(entry).to_be_visible()
            entry.click()
            page.locator('#voiceBackupStart').click()
            expect(page.locator('#metaHost')).to_have_text('example.org', timeout=15_000)
            expect(page.locator('#voiceHeardText')).to_contain_text('افحص الرابط')
            assert page.evaluate('backupCaptures') == 1 and sent == [160044]
            assert page.evaluate("backupTracks.length === 1 && backupTracks.every((track) => track.readyState === 'ended')")
            assert not outside, outside
    print('chromium: AudioWorklet captured a synthetic WAV after opt-in, posted once on loopback and released the track.')


def check_native_bridge(browser, site, block_external):
    bridge_mock = '''
    window.nativeVoiceMock = {starts: [], cancels: [], listeners: new Set(), error: null};
    window.Capacitor = {
      isNativePlatform: () => true, getPlatform: () => window.mockNativePlatform,
      Plugins: { LatenkhadeVoice: {
        addListener: async (_, notify) => {
          nativeVoiceMock.listeners.add(notify);
          return {remove: async () => nativeVoiceMock.listeners.delete(notify)};
        },
        start: async (config) => {
          nativeVoiceMock.starts.push(config);
          if (nativeVoiceMock.error) throw {code: nativeVoiceMock.error};
        },
        cancel: async (config) => { nativeVoiceMock.cancels.push(config); }
      } }
    };
    nativeVoiceMock.emit = (event) => nativeVoiceMock.listeners.forEach((notify) => notify(event));
    '''
    for platform in ('ios', 'android'):
        with browser.new_context(service_workers='block') as context:
            context.route('**/*', block_external)
            context.add_init_script(VOICE_MOCK + f'window.mockNativePlatform = "{platform}";' + bridge_mock)
            page = context.new_page()
            enter(page, site)
            expect(page.locator('#voiceCommandPrivacy')).to_contain_text('التعرّف المحلي')
            page.locator('#simpleScanInput').fill(TEST_LINK)
            button = page.locator('#voiceCommandBtn')
            button.click()
            page.wait_for_function('nativeVoiceMock.starts.length === 1')
            first = page.evaluate('nativeVoiceMock.starts[0]')
            assert first['language'] == 'ar-SA'
            page.evaluate("""() => nativeVoiceMock.emit({sessionId:'stale',type:'result',text:'افحص الرابط'})""")
            assert page.evaluate('voiceTriggeredScans') == 0
            with no_scan_requests(page):
                page.evaluate("""(sessionId) => {
                    nativeVoiceMock.emit({sessionId,type:'listening'});
                    nativeVoiceMock.emit({sessionId,type:'interim'});
                    nativeVoiceMock.emit({sessionId,type:'result',text:'ابحث الرابط'});
                }""", first['sessionId'])
                expect(page.locator('#metaHost')).to_have_text('example.org')
            assert page.evaluate('voiceTriggeredScans') == 1
            assert page.evaluate('mockRecognition.length') == 0
            page.wait_for_function('nativeVoiceMock.listeners.size === 0 && nativeVoiceMock.cancels.length === 1')
            assert page.evaluate('nativeVoiceMock.cancels[0]') == {'sessionId': first['sessionId']}
            page.evaluate("nativeVoiceMock.error = 'language-not-supported'")
            button.click()
            expect(page.locator('#voiceCommandStatus')).to_contain_text('باللغة العربية غير متاح')
            assert page.evaluate('voiceTriggeredScans') == 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    parser.add_argument('--executable')
    parser.add_argument('--skip-audio-capture', action='store_true')
    args = parser.parse_args()
    options = {'executable_path': args.executable} if args.executable else {}
    with serve_site() as (site, _), sync_playwright() as playwright:
        origin = urlsplit(site).netloc
        external = []

        def block_external(route):
            if is_local_resource(route.request.url, origin):
                route.continue_()
            else:
                external.append(route.request.url)
                route.abort()

        with getattr(playwright, args.engine).launch(**options) as browser:
            with browser.new_context(viewport={'width': 390, 'height': 844}, user_agent=IOS_BROWSER,
                                     service_workers='block') as context:
                context.route('**/*', block_external)
                context.add_init_script(VOICE_MOCK + '''
                  window.webkitSpeechRecognition = window.SpeechRecognition;
                  window.SpeechRecognition = undefined;
                ''')
                page = context.new_page()
                enter(page, site)
                check_event_order(page)
                check_repeated_iphone_transcript(page)
                check_unsafe_results_and_missing_values(page)
                check_error_end_timeout(page)
                check_cancellation_and_diagnostics(page)
                check_main_playback_and_navigation_privacy(context.new_page(), site)
            check_unsupported(browser, site, block_external)
            if args.engine == 'chromium':
                check_stalled_analyzer(browser, site, block_external)
                check_native_bridge(browser, site, block_external)
        assert not external, external
        if args.engine == 'chromium' and not args.skip_audio_capture:
            check_backup_capture(playwright, options)
    print(f'{args.engine}: simulated speech lifecycle, command execution, privacy and fallback passed.')


if __name__ == '__main__':
    main()
