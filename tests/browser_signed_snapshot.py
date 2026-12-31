"""Exercise the operator-enabled list with an ephemeral key and inert URLs."""

import argparse
import base64
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from browser_platform import local_site


MATCH = 'https://review-list.example/public-training-only'
MISS = 'https://example.org/no-match'


def fixture():
    now = datetime.now(timezone.utc).replace(microsecond=0)

    def stamp(value):
        return value.isoformat().replace('+00:00', 'Z')

    manifest = json.dumps({
        'schemaVersion': 1, 'source': 'review-sandbox', 'revision': 'synthetic-review',
        'scope': 'production', 'license': 'CC0-1.0', 'generatedAt': stamp(now - timedelta(minutes=1)),
        'expiresAt': stamp(now + timedelta(hours=1)), 'sequence': 7,
        'hashes': [sha256(MATCH.encode()).hexdigest()],
    }, separators=(',', ':')).encode()
    command = """
        const {webcrypto} = require('node:crypto');
        const {readFileSync} = require('node:fs');
        void (async () => {
          const {subtle} = webcrypto;
          const keys = await subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify']);
          const signature = await subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, keys.privateKey, readFileSync(0));
          const publicKey = await subtle.exportKey('spki', keys.publicKey);
          process.stdout.write(JSON.stringify([Buffer.from(publicKey).toString('base64'),
            Buffer.from(signature).toString('base64')]));
        })();
    """
    key, signature = json.loads(subprocess.run(['node', '-e', command], input=manifest,
                                                capture_output=True, check=True).stdout)
    return key, manifest, base64.b64decode(signature)


def exercise(browser, site):
    key, manifest, signature = fixture()
    html = (Path(__file__).resolve().parents[1] / 'index.html').read_text(encoding='utf-8')
    tag = '<script src="threat-snapshot-loader.js?v=35" defer></script>'
    assert html.count(tag) == 1
    html = html.replace(tag, tag.replace(' defer', f' data-snapshot-key="{key}"'
                                        ' data-snapshot-source="review-sandbox" data-snapshot-license="CC0-1.0"'
                                        ' data-snapshot-minimum-sequence="7" defer'))
    with browser.new_context(service_workers='block') as context:
        page = context.new_page()
        evidence_paths = []
        errors = []
        origin = urlsplit(site).netloc
        page.on('pageerror', lambda error: errors.append(str(error)))

        def routing(route):
            url = urlsplit(route.request.url)
            assert route.request.method == 'GET' and url.netloc == origin, route.request.url
            assert 'public-training-only' not in route.request.url
            if route.request.url == site:
                route.fulfill(content_type='text/html; charset=utf-8', body=html)
            elif url.path.endswith('/assets/threat-snapshot/snapshot.json'):
                evidence_paths.append(url.path)
                route.fulfill(content_type='application/json', body=manifest)
            elif url.path.endswith('/assets/threat-snapshot/snapshot.sig'):
                evidence_paths.append(url.path)
                route.fulfill(content_type='application/octet-stream', body=signature)
            else:
                route.continue_()

        context.route('**/*', routing)
        page.goto(site, wait_until='load')
        assert not evidence_paths
        result = page.locator('#linkResult')
        url = page.locator('#urlInput')
        url.fill(MATCH)
        page.locator('#checkLinkBtn').click()
        expect(result.get_by_role('heading', name='تهديد معروف')).to_be_visible()
        expect(result).to_contain_text('ظهر تطابق دقيق في قائمة مؤشرات التهديد')
        expect(result).to_contain_text('review-sandbox')
        expect(result).not_to_contain_text('public-training-only')
        url.fill(MISS)
        page.locator('#checkLinkBtn').click()
        expect(result).to_contain_text('لم يظهر تطابق في قائمة المؤشرات المتاحة')
        expect(result).to_contain_text('هذه النتيجة لا تعني أن الرابط آمن')
        assert len(evidence_paths) == 2, evidence_paths
        assert not errors, errors


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--executable')
    args = cli.parse_args()
    with local_site(False) as site, sync_playwright() as play:
        with play.chromium.launch(executable_path=args.executable) as browser:
            exercise(browser, site)
    print('Signed local list: fixed origin, match, no-match, and no address disclosure passed.')
