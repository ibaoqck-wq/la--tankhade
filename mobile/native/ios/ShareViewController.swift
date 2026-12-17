import UIKit
import UniformTypeIdentifiers
import WebKit

final class ShareViewController: UIViewController, WKNavigationDelegate {
    private let maxLength = 8192
    private let result = UILabel()
    private let scan = UIButton(type: .system)
    private var pending: String?
    private var scanner: WKWebView?
    private var scannerDocument: URL?
    private var ready = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.semanticContentAttribute = .forceRightToLeft

        let title = UILabel()
        title.text = "فحص الرابط في لاتنخدع"
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        title.textAlignment = .right
        title.numberOfLines = 0
        title.accessibilityTraits = .header
        result.font = .preferredFont(forTextStyle: .body)
        result.adjustsFontForContentSizeCategory = true
        result.textAlignment = .right
        result.numberOfLines = 0
        result.text = "جارٍ تجهيز الفحص على الجهاز."
        scan.setTitle("افحص الرابط", for: .normal)
        scan.isEnabled = false
        scan.addTarget(self, action: #selector(inspect), for: .touchUpInside)
        let close = UIButton(type: .system)
        close.setTitle("إغلاق", for: .normal)
        close.addTarget(self, action: #selector(finish), for: .touchUpInside)

        let scroll = UIScrollView()
        let stack = UIStackView(arrangedSubviews: [title, result, scan, close])
        stack.axis = .vertical
        stack.spacing = 16
        for button in [scan, close] {
            button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
            button.titleLabel?.adjustsFontForContentSizeCategory = true
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        }
        view.addSubview(scroll)
        scroll.addSubview(stack)
        scroll.translatesAutoresizingMaskIntoConstraints = false
        stack.translatesAutoresizingMaskIntoConstraints = false
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: safe.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48)
        ])
        receive()
    }

    private func receive() {
        let attachments = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let urlProviders = attachments.filter { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) }
        let candidates = urlProviders.isEmpty ? attachments.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
        } : urlProviders
        guard candidates.count == 1, let provider = candidates.first else {
            status("شارك رابط ويب واحداً، أو انسخه والصقه داخل لاتنخدع.")
            return
        }
        let type = urlProviders.isEmpty ? UTType.plainText : UTType.url
        provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { [weak self] item, _ in
            let text = (item as? URL)?.absoluteString ?? (item as? String)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, let shared = text, shared.utf16.count <= self.maxLength,
                      let match = self.singleWebLink(shared) else {
                    self?.status("تعذّر استلام رابط ويب واحد. انسخه والصقه داخل لاتنخدع.")
                    return
                }
                self.pending = match
                self.loadScanner()
            }
        }
    }

    private func singleWebLink(_ text: String) -> String? {
        guard let pattern = try? NSRegularExpression(pattern: #"https?://[^\s<>]+"#, options: .caseInsensitive) else { return nil }
        let hits = pattern.matches(in: text, range: NSRange(text.startIndex..<text.endIndex, in: text))
        guard hits.count == 1, let hit = hits.first, let range = Range(hit.range, in: text) else { return nil }
        return String(text[range])
    }

    private func loadScanner() {
        guard let document = Bundle.main.url(forResource: "share", withExtension: "html", subdirectory: "ShareWeb") else {
            status("تعذّر تجهيز الفاحص. جرّب اللصق داخل لاتنخدع.")
            return
        }
        scannerDocument = document.standardizedFileURL
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        scanner = web
        web.loadFileURL(document, allowingReadAccessTo: document.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url
        let local = target?.isFileURL == true && target?.standardizedFileURL == scannerDocument
        decisionHandler(local && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard pending != nil else { return }
        ready = true
        scan.isEnabled = true
        status("وصل رابط. اضغط «افحص الرابط» لقراءة مؤشراته على جهازك دون فتحه.")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        status("تعذّر تجهيز الفاحص. جرّب اللصق داخل لاتنخدع.")
    }

    @objc private func inspect() {
        guard ready, let raw = pending else { return }
        pending = nil
        scan.isEnabled = false
        // The shared URL is an argument to the packaged parser. It is never a navigation or executable string.
        scanner?.callAsyncJavaScript("const result = LinkScanner.inspectUrl(address); return {level: result.riskLevel, reason: result.findings[0] || ''};",
                                     arguments: ["address": raw], in: nil, in: .page) { [weak self] outcome in
            guard case let .success(value) = outcome, let parsed = value as? [String: String] else {
                self?.status("تعذّر تقييم الرابط. جرّب اللصق داخل لاتنخدع.")
                return
            }
            let headline: String
            switch parsed["level"] {
            case "high": headline = "اشتباه مرتفع"
            case "medium": headline = "يحتاج إلى تحقق"
            case "unassessable": headline = "تعذّر تقييم الرابط"
            default: headline = "لا تظهر مؤشرات واضحة"
            }
            let explanation = parsed["reason"] ?? ""
            self?.status("\(headline). \(explanation) الفحص محلي وقد يفوّت الاحتيال. لا تشارك بياناتك أو رمز التحقق.")
        }
    }

    private func status(_ message: String) {
        result.text = message
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    @objc private func finish() {
        pending = nil
        scanner = nil
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
}
