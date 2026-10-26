import Foundation

/// Strong → Profile → Settings → Export data → Share → HealthTrack. The app is offered for CSV
/// files (CFBundleDocumentTypes) and forwards the file to the ingest function.
enum StrongImport {
    static func upload(fileAt url: URL) async -> String {
        guard url.isFileURL else { return "Откройте в HealthTrack CSV-файл из Strong." }
        guard let token = Keychain.get("token"), let ingest = AppConfig.ingestURL else {
            return "Сначала подключите синхронизацию: «Ещё» → «Источники» → «Подключить»."
        }
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
            // "Copy to HealthTrack" leaves a copy in Documents/Inbox
            if url.path.contains("/Inbox/") { try? FileManager.default.removeItem(at: url) }
        }
        guard let data = try? Data(contentsOf: url) else { return "Не удалось прочитать файл." }

        var components = URLComponents(url: ingest, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "format", value: "strong")]
        var request = URLRequest(url: components.url!, timeoutInterval: 120)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("text/csv; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("ios/\(AppConfig.version)", forHTTPHeaderField: "X-HealthTrack-Client")
        request.httpBody = data
        do {
            let (body, response) = try await URLSession.shared.data(for: request)
            let reply = try? JSONDecoder().decode(ServerReply.self, from: body)
            let ok = ((response as? HTTPURLResponse)?.statusCode ?? 0) < 300 && reply?.ok != false
            if ok {
                // Strong also writes the session to Health: send it with the watch's pulse and calories.
                Task { await SyncEngine.shared.sync(.recent(days: 2), reason: .strong) }
            }
            return reply?.message ?? (ok ? "Готово" : "Сервер не принял файл")
        } catch {
            return SyncEngine.describe(error)
        }
    }
}
