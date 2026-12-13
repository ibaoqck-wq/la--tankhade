// Compiled in the App target alongside the generated AppDelegate.
import Foundation
import UIKit
import WebKit
import Capacitor

@objc(LatenkhadeViewController)
final class LatenkhadeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LatenkhadeBridge())
    }
}

@objc(LatenkhadeBridge)
final class LatenkhadeBridge: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LatenkhadeBridge"
    let jsName = "LatenkhadeBridge"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise)
    ]
    private let approved: Set<String> = [
        /* approved external URLs inserted by prepare-native */
    ]

    override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url else { return NSNumber(value: true) }
        return NSNumber(value: url.scheme != "capacitor" || url.host != "localhost"
                        || url.user != nil || url.password != nil || url.port != nil)
    }

    private func permitsExternal(_ value: String) -> Bool {
        if approved.contains(value) { return true }
        let prefix = "https://wa.me/966118136644?text="
        let textPrefix = "تحقق من الموقع التالي: "
        guard value.hasPrefix(prefix), value.count <= 2048, !value.contains("&"), !value.contains("#"),
              let message = String(value.dropFirst(prefix.count)).removingPercentEncoding,
              message.hasPrefix(textPrefix),
              let origin = URLComponents(string: String(message.dropFirst(textPrefix.count))),
              let scheme = origin.scheme, ["http", "https"].contains(scheme) else { return false }
        return origin.host?.isEmpty == false && origin.user == nil && origin.password == nil
            && origin.path.isEmpty && origin.query == nil && origin.fragment == nil
    }

    @objc func openExternal(_ call: CAPPluginCall) {
        guard let value = call.getString("url"), permitsExternal(value), let url = URL(string: value) else {
            call.reject("External URL not approved")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("External handler unavailable") }
            }
        }
    }
}
