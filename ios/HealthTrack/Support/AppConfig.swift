import Foundation

enum AppConfig {
    /// The web app shown in the shell. Debug builds accept `-HTWebURL http://localhost:5173`.
    static var webURL: URL {
        if let override = UserDefaults.standard.string(forKey: "HTWebURL"), let url = URL(string: override) { return url }
        return URL(string: info("HTWebURL") ?? "https://healthtrack-mauve-eta.vercel.app")!
    }

    /// The ingest Edge Function. The web app passes its own when it connects the phone.
    static var ingestURL: URL? {
        if let saved = UserDefaults.standard.string(forKey: "ingestURL"), let url = URL(string: saved) { return url }
        return info("HTIngestURL").flatMap(URL.init(string:))
    }

    static func setIngestURL(_ url: URL?) {
        UserDefaults.standard.set(url?.absoluteString, forKey: "ingestURL")
    }

    static var version: String {
        "\(info("CFBundleShortVersionString") ?? "1.0") (\(info("CFBundleVersion") ?? "1"))"
    }

    private static func info(_ key: String) -> String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: key) as? String, !value.isEmpty else { return nil }
        return value
    }
}
