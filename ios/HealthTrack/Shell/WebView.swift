import SwiftUI
import WebKit

/// WKWebView with the HealthTrack bridge:
///   web → app: `window.HealthTrackNative.post({ type: 'connect' | 'syncNow' | 'syncHistory' | 'disconnect' | 'getStatus' | 'theme'
///              | 'enableNotifications' | 'testNotification', … })`
///   app → web: `window` event `healthtrack-native` with the sync status (src/lib/native.ts).
struct WebView: UIViewRepresentable {
    let url: URL
    let status: SyncStatus
    let reloadToken: Int
    /// A path to open on top of the app, e.g. from a tapped notification.
    let openPath: String?
    let onTheme: (Color, Bool) -> Void
    let onLoad: (String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "healthtrack")
        controller.addUserScript(WKUserScript(source: Self.bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "HealthTrackApp/\(AppConfig.version)"

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = .clear
        #if DEBUG
        web.isInspectable = true
        #endif
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pullToRefresh(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        context.coordinator.web = web
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.reloadToken != reloadToken {
            context.coordinator.reloadToken = reloadToken
            web.load(URLRequest(url: url))
        }
        if openPath == nil {
            context.coordinator.openedPath = nil
        } else if let path = openPath, path != context.coordinator.openedPath, let target = URL(string: path, relativeTo: url) {
            context.coordinator.openedPath = path
            web.load(URLRequest(url: target.absoluteURL))
            Task { @MainActor in DeepLink.shared.path = nil }
        }
        context.coordinator.push(status)
    }

    /// Announces the shell to the web app and reports its background colour for the safe areas.
    private static var bootstrap: String {
        """
        (() => {
          const post = (msg) => window.webkit.messageHandlers.healthtrack.postMessage(msg);
          window.HealthTrackNative = { platform: 'ios', version: '\(AppConfig.version)', post };
          const theme = () => post({ type: 'theme', background: getComputedStyle(document.body).backgroundColor });
          addEventListener('DOMContentLoaded', () => {
            theme();
            new MutationObserver(theme).observe(document.documentElement, { attributes: true });
            matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme);
          });
        })();
        """
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: WebView
        weak var web: WKWebView?
        var reloadToken = 0
        var openedPath: String?
        private var lastPushed: SyncStatus?
        private var loaded = false

        init(_ parent: WebView) {
            self.parent = parent
        }

        @objc func pullToRefresh(_ control: UIRefreshControl) {
            web?.reload()
            control.endRefreshing()
        }

        @MainActor func push(_ status: SyncStatus, force: Bool = false) {
            guard loaded, force || status != lastPushed, let web else { return }
            lastPushed = status
            web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('healthtrack-native', { detail: \(StatusStore.shared.json()) }))")
        }

        // MARK: Messages from the web app

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            Task { @MainActor in await handle(type, body) }
        }

        @MainActor private func handle(_ type: String, _ body: [String: Any]) async {
            switch type {
            case "getStatus":
                push(StatusStore.shared.status, force: true)
            case "theme":
                if let css = body["background"] as? String, let rgb = Self.parseRGB(css) {
                    let luminance = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b
                    parent.onTheme(Color(red: rgb.r, green: rgb.g, blue: rgb.b), luminance < 0.5)
                }
            case "connect":
                guard let token = body["token"] as? String, token.hasPrefix("ht_") else { return }
                Keychain.set(token, for: "token")
                if let ingest = (body["ingestUrl"] as? String).flatMap(URL.init(string:)) { AppConfig.setIngestURL(ingest) }
                StatusStore.shared.update {
                    $0.connected = true
                    $0.lastError = nil
                }
                do {
                    try await SyncEngine.shared.requestAuthorization()
                } catch {
                    StatusStore.shared.update { $0.lastError = SyncEngine.describe(error) }
                    return
                }
                await SyncEngine.shared.startObserving()
                await SyncEngine.shared.sync(.recent(days: 30), reason: .connect)
            case "syncNow":
                await SyncEngine.shared.sync(.recent(days: 7), reason: .manual)
            case "syncHistory":
                await SyncEngine.shared.sync(.history, reason: .manual)
            case "enableNotifications":
                await Notifier.enable()
            case "testNotification":
                await Notifier.test()
            case "disconnect":
                Keychain.set(nil, for: "token")
                await SyncEngine.shared.disconnect()
                StatusStore.shared.update {
                    $0.connected = false
                    $0.lastMessage = nil
                    $0.lastError = nil
                }
            default:
                break
            }
        }

        private static func parseRGB(_ css: String) -> (r: Double, g: Double, b: Double)? {
            let parts = css.components(separatedBy: CharacterSet(charactersIn: "0123456789.").inverted).compactMap(Double.init)
            guard parts.count >= 3 else { return nil }
            return (parts[0] / 255, parts[1] / 255, parts[2] / 255)
        }

        // MARK: Navigation

        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            parent.onLoad(nil)
            Task { @MainActor in push(StatusStore.shared.status, force: true) }
        }

        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            parent.onLoad(error.localizedDescription)
        }

        func webView(
            _ web: WKWebView,
            decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            // Links to other sites open in Safari; the app stays on HealthTrack.
            if let target = action.request.url, let scheme = target.scheme, ["http", "https"].contains(scheme),
               target.host != parent.url.host, action.navigationType == .linkActivated {
                UIApplication.shared.open(target)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ web: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for action: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let target = action.request.url { UIApplication.shared.open(target) }
            return nil
        }
    }
}
