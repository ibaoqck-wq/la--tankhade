"""Loopback interaction checks for the community and first-hour safety tools."""

import argparse
from urllib.parse import urlsplit

from browser_platform import local_site
from playwright.sync_api import expect, sync_playwright

BROWSER_MOCKS = """
window.communityInteractions = { shares: [], spoken: [], prints: 0 };
Object.defineProperty(navigator, 'share', {
  value: (payload) => { communityInteractions.shares.push(payload); return Promise.resolve(); },
});
Object.defineProperty(navigator, 'clipboard', {
  value: { writeText: () => Promise.reject(new DOMException('Unavailable', 'NotAllowedError')) },
});
Object.defineProperty(window, 'SpeechSynthesisUtterance', {
  value: class { constructor(text) { this.text = text; } },
});
Object.defineProperty(window, 'speechSynthesis', {
  value: {
    getVoices: () => [{lang: 'ar-SA', localService: true}],
    addEventListener() {},
    cancel() { communityInteractions.cancelled = true; },
    speak(utterance) {
      communityInteractions.spoken.push(utterance.text);
      utterance.onstart?.();
    },
  },
});
window.print = () => {
  communityInteractions.prints += 1;
  communityInteractions.printWorkshopOnly = document.documentElement.classList.contains('community-workshop-print');
  window.dispatchEvent(new Event('afterprint'));
};
"""


def check_community(page, site):
    requests = []
    page.on("request", lambda request: requests.append((request.method, request.url)))
    page.add_init_script(BROWSER_MOCKS)
    page.goto(site, wait_until="load")

    pressure = page.locator("#under-pressure")
    expect(pressure.locator("li")).to_have_count(5)
    expect(pressure.get_by_role("heading")).to_have_text("أنا تحت الضغط")
    pressure.get_by_role("link", name="اطلب مشورة الأسرة").click()
    expect(page.locator("#family-shield")).to_have_attribute("open", "")
    expect(page.locator("#family-share-open")).to_be_visible()

    private_sample = "unique-fixture-sensitive-marker"
    page.locator("#urlInput").fill("https://example.org/" + private_sample)
    page.locator("#messageInput").fill(private_sample)
    page.locator("#family-share-reason").select_option("code")
    expected = page.locator("#family-share-preview").inner_text()
    assert "رمز تحقق" in expected
    assert private_sample not in expected
    page.locator("#family-share-open").click()
    expect(page.locator("#family-share-status")).to_contain_text("انتهت المشاركة")
    assert page.evaluate("window.communityInteractions.shares") == [{"text": expected}]
    page.locator("#family-share-copy").click()
    expect(page.locator("#family-share-fallback")).to_have_value(expected)
    expect(page.locator("#family-share-fallback")).to_be_focused()

    first_hour = page.locator("#first-hour")
    options = first_hour.locator("details")
    expect(options).to_have_count(7)
    for option in options.all():
        option.locator("summary").click()
        expect(option.locator("p")).to_be_visible()
    expect(first_hour.get_by_role("link", name="الإبلاغ عن رسالة نصية")).to_have_attribute(
        "href", "https://www.cst.gov.sa/services/330330-Service"
    )
    first_hour.get_by_role("button", name="اقرأ تعليمات الإبلاغ").click()
    expect(first_hour.get_by_role("status")).to_contain_text("صوت عربي محلي")
    assert "هيئة الاتصالات" in page.evaluate("window.communityInteractions.spoken.at(-1)")
    first_hour.get_by_role("button", name="أوقف قراءة التعليمات").click()
    expect(first_hour.get_by_role("status")).to_contain_text("توقفت القراءة")

    calls = page.locator("#call-practice")
    calls.locator("summary").click()
    for choice, response in (("bank", 0), ("authority", 1), ("relative", 0),
                             ("code", 1), ("account", 0), ("job", 1)):
        calls.locator("select").select_option(choice)
        answers = calls.get_by_role("group", name="اختر رداً على المكالمة").get_by_role("button")
        expect(answers).to_have_count(2)
        answers.nth(1 - response).click()
        expect(calls.locator("#community-call-feedback")).to_contain_text("راجع خيارك")
        answers.nth(response).click()
        expect(calls.locator("#community-call-feedback")).to_contain_text("تصرف مناسب")

    shop = page.locator("#shop-checklist")
    shop.locator("summary").click()
    expect(shop.get_by_role("link", name="الاستعلام عن توثيق المتجر")).to_have_attribute(
        "href", "https://eauthenticate.saudibusiness.gov.sa/inquiry"
    )
    field = shop.locator("#community-shop-url")
    verdict = shop.locator("#community-shop-result")
    field.fill("not a URL")
    shop.get_by_role("button", name="اعرض مؤشرات المتجر").click()
    expect(verdict).to_contain_text("تعذّر تقييم")
    field.fill("https://bit.ly/web-test-fixture")
    shop.get_by_role("button", name="اعرض مؤشرات المتجر").click()
    expect(verdict).to_contain_text("تعذّر التحقق من الوجهة النهائية")
    field.fill("https://shop.example.org/?private=" + private_sample)
    shop.get_by_role("checkbox", name="رسوم الاسترجاع أو شروطه غير واضحة.").check()
    shop.get_by_role("button", name="اعرض مؤشرات المتجر").click()
    expect(verdict).to_contain_text("التحقق قبل الدفع")
    expect(verdict.locator("bdi")).to_have_text("example.org")
    expect(shop.locator("#community-shop-reasons")).to_contain_text("الاسترجاع")
    expect(shop.locator("#community-shop-reasons")).not_to_contain_text(private_sample)
    assert page.evaluate("""() => {
      window.dispatchEvent(new Event('pagehide'));
      return !document.getElementById('community-shop-url').value;
    }""")
    expect(verdict).to_be_hidden()

    workshop = page.locator("#ambassador-workshop")
    workshop.locator("summary").click()
    expect(workshop.locator("img")).to_have_attribute("src", "assets/community/qr-family.png")
    workshop.get_by_role("button", name="اطبع بطاقة الورشة").click()
    assert page.evaluate("window.communityInteractions.prints === 1 && window.communityInteractions.printWorkshopOnly")
    expect(page.locator("html")).not_to_have_class("community-workshop-print")

    unexpected = [(method, url) for method, url in requests if method != "GET" or
                  urlsplit(url.removeprefix("blob:")).netloc != urlsplit(site).netloc or private_sample in url]
    assert not unexpected, unexpected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", default="chromium", choices=("chromium", "firefox", "webkit"))
    parser.add_argument("--executable")
    args = parser.parse_args()
    with sync_playwright() as playwright, local_site(False) as site:
        browser = getattr(playwright, args.engine).launch(executable_path=args.executable)
        page = browser.new_page(viewport={"width": 390, "height": 844}, service_workers="block")
        check_community(page, site)
        browser.close()
    print("Community guides, private family share, local reading, mock call practice, store checks and print passed")


if __name__ == "__main__":
    main()
