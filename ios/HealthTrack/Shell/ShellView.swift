import SwiftUI

/// The web app full screen; the safe areas take its background colour.
struct ShellView: View {
    @EnvironmentObject private var status: StatusStore
    @ObservedObject private var link = DeepLink.shared
    @State private var background = Color(.systemBackground)
    @State private var dark: Bool?
    @State private var loading = true
    @State private var loadError: String?
    @State private var reloadToken = 0

    var body: some View {
        ZStack {
            background.ignoresSafeArea()
            WebView(
                url: AppConfig.webURL,
                status: status.status,
                reloadToken: reloadToken,
                openPath: link.path,
                onTheme: { color, isDark in
                    background = color
                    dark = isDark
                },
                onLoad: { error in
                    loading = false
                    loadError = error
                }
            )
            .opacity(loadError == nil ? 1 : 0)
            if loading && loadError == nil {
                ProgressView()
            }
            if let loadError {
                VStack(spacing: 12) {
                    Image(systemName: "wifi.exclamationmark").font(.largeTitle).foregroundStyle(.secondary)
                    Text("Не удалось открыть HealthTrack").font(.headline)
                    Text(loadError).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Button("Повторить") {
                        self.loadError = nil
                        loading = true
                        reloadToken += 1
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(32)
            }
        }
        .preferredColorScheme(dark.map { $0 ? .dark : .light })
        #if DEBUG
        .task { await DebugTools.afterLaunch() }
        #endif
    }
}
