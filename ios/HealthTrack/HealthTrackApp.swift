import SwiftUI

/// HealthTrack for iPhone: the web app in a native shell, plus what only an app can do —
/// read Apple Health in the background and accept CSV files shared from Strong.
@main
struct HealthTrackApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var status = StatusStore.shared
    @State private var importMessage: String?

    var body: some Scene {
        WindowGroup {
            ShellView()
                .environmentObject(status)
                .onOpenURL { url in
                    // healthtrack://sync, healthtrack://sync?history — for automations and debugging
                    if url.scheme == "healthtrack" {
                        let history = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains { $0.name == "history" } == true
                        Task { await SyncEngine.shared.sync(history ? .history : .recent(days: 7), reason: .manual) }
                        return
                    }
                    Task { importMessage = await StrongImport.upload(fileAt: url) }
                }
                .alert(
                    "Импорт из Strong",
                    isPresented: Binding(get: { importMessage != nil }, set: { if !$0 { importMessage = nil } })
                ) {
                    Button("OK", role: .cancel) {}
                } message: {
                    Text(importMessage ?? "")
                }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                // An interrupted history upload continues; otherwise refresh the last week.
                let resume = SyncEngine.historyInterrupted
                Task { await SyncEngine.shared.sync(resume ? .history : .recent(days: 7), reason: resume ? .manual : .foreground) }
                Task { await Notifier.refresh(ask: true) }
            case .background:
                BackgroundRefresh.schedule()
            default:
                break
            }
        }
    }
}
