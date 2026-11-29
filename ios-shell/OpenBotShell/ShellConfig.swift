import CryptoKit
import Foundation

/// Where the app points and which test hooks are on, read once at launch.
///
/// The test hooks exist only in DEBUG builds: in a release build every one of them is off whatever
/// the launch environment says, because the code that reads them is not compiled.
struct ShellConfig {
    /// scheme://host[:port] of the OpenBot web app: the chosen self-hosted OpenBot, or OpenBot Cloud.
    /// Every "own origin" check in the app compares against this.
    let baseURL: URL
    /// OpenBot Cloud's origin (Info.plist's OpenBotBaseURL; a test build's OPENBOT_BASE_URL).
    var cloudURL: URL
    /// A self-hosted OpenBot the person chose (kept in UserDefaults, not a secret).
    var isSelfHosted: Bool { baseURL != cloudURL }
    /// OPENBOT_BASE_URL as given, path and query included: what the DEBUG plain mode loads.
    var startURL: URL?
    /// CFBundleShortVersionString, told to the page as `__OPENBOT_NATIVE_SHELL__.version`.
    let version: String
    let diagnosticsEnabled: Bool
    let testName: String
    /// The sign-in sheet keeps no cookies and shares nothing with Safari, and iOS asks no consent.
    let ephemeralSignIn: Bool
    /// Who navigates: the native tab bar with the web app's per-tab stacks (`tabs`, the default), or
    /// the web app's own sidebar and history in a full-height web view (`web`). A shipped setting,
    /// Info.plist's `OpenBotNavigation` (project.yml: the build setting OPENBOT_NAVIGATION; `web` in
    /// the DebugWebNav configuration); nothing at launch overrides it.
    var navigation: Navigation = .fromInfoPlist()
    var webNavigation: Bool { navigation == .web }

    // DEBUG-only hooks (see README.md).
    var plainWebView = false
    var resetDataStore = false
    var testSessionCookie: String?
    var staleSessionCookie = false
    var handoffAuto = false
    var debugSheetURL: URL?
    var forceOffline = false
    var forceOfflineSeconds: Double?
    /// Draws the whole app, web view included, in dark mode (XCUIDevice's appearance switch does not
    /// reach the app on the CI simulator).
    var forceDark = false
    /// Waits this long before the first page load when signed in, so tests can see the skeleton.
    var delayFirstLoadSeconds: Double?
    /// Plants `better-auth.session_token=<value>` (the plain name the http mock uses).
    var testPlainSessionCookie: String?
    /// Kills the web content process this long after a signed-in launch, as iOS does under memory
    /// pressure, to test the recovery.
    var killContentAfterSeconds: Double?
    /// Loads this URL, through the exact call `enter` uses (same headers), in place of `enter`: the
    /// probe echoes the request's headers back (the Sec-Fetch-* measurement).
    var testEnterProbeURL: URL?
    /// Signed in, this long after launch: the same call as a renewal's `enter`, with a page showing.
    var testEnterProbeAfterSeconds: Double?
    /// Planted as `better-auth.session_token` after the launch has decided "signed out": a live
    /// session left in a web view that shows the sign-in screen.
    var testLateSessionCookie: String?
    /// Names of the page's controls whose on-screen centres the app reads from the page twice a
    /// second and shows in the DEBUG label `debug-rects`, so a UI test can tap them by coordinate
    /// where accessibility queries into the page are slow (the web navigation's drawer).
    var testTargets: [String] = []

    enum Navigation: String {
        case tabs, web
        static func fromInfoPlist() -> Navigation {
            let value = (Bundle.main.object(forInfoDictionaryKey: "OpenBotNavigation") as? String) ?? ""
            return Navigation(rawValue: value.lowercased()) ?? .tabs
        }
    }

    /// Set when the app is built again for another server: the launch's test hooks (a reset, planted
    /// cookies, delays) ran once already and must not run again.
    static var restarting = false

    static func fromEnvironment(_ environment: [String: String] = ProcessInfo.processInfo.environment) -> ShellConfig {
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0"
        // A store build reads nothing from its launch environment: these four exist only in DEBUG
        // builds and in the Release build CI tests with (OPENBOT_TEST_ENVIRONMENT, set on its
        // xcodebuild command line). CI greps a plain Release binary for their names.
        var diagnostics = false
        var testName = ""
        var ephemeral = false
        var baseOverride: String?
        #if DEBUG || OPENBOT_TEST_ENVIRONMENT
        diagnostics = environment["OPENBOT_SHELL_DIAGNOSTICS"] == "1"
        testName = environment["OPENBOT_SHELL_TEST_NAME"] ?? ""
        ephemeral = environment["OPENBOT_SHELL_EPHEMERAL_SIGN_IN"] == "1"
        baseOverride = environment["OPENBOT_BASE_URL"]
        #endif
        let cloud = resolveBaseURL(override: baseOverride)
        #if DEBUG
        // A test's reset also forgets a self-hosted choice.
        if environment["OPENBOT_SHELL_RESET"] == "1", !restarting { saveSelfHosted(nil) }
        #endif
        var config = ShellConfig(
            baseURL: savedSelfHosted() ?? cloud,
            cloudURL: cloud,
            version: version,
            diagnosticsEnabled: diagnostics,
            testName: testName,
            ephemeralSignIn: ephemeral
        )
        if let value = baseOverride, let url = URL(string: value) { config.startURL = url }
        #if DEBUG
        config.plainWebView = environment["OPENBOT_SHELL_PLAIN_WEBVIEW"] == "1"
        config.resetDataStore = environment["OPENBOT_SHELL_RESET"] == "1"
        if let cookie = environment["OPENBOT_SHELL_TEST_SESSION_COOKIE"], !cookie.isEmpty {
            config.testSessionCookie = cookie
        }
        config.staleSessionCookie = environment["OPENBOT_SHELL_TEST_STALE_SESSION"] == "1"
        config.handoffAuto = environment["OPENBOT_SHELL_HANDOFF_AUTO"] == "1"
        if let value = environment["OPENBOT_SHELL_DEBUG_SHEET_URL"], let url = URL(string: value),
           url.scheme == "https" || url.scheme == "http" {
            config.debugSheetURL = url
        }
        config.forceOffline = environment["OPENBOT_SHELL_FORCE_OFFLINE"] == "1"
        if let value = environment["OPENBOT_SHELL_FORCE_OFFLINE_SECONDS"], let seconds = Double(value), seconds > 0 {
            config.forceOfflineSeconds = seconds
        }
        config.forceDark = environment["OPENBOT_SHELL_FORCE_DARK"] == "1"
        if let value = environment["OPENBOT_SHELL_DELAY_FIRST_LOAD_SECONDS"], let seconds = Double(value), seconds > 0 {
            config.delayFirstLoadSeconds = seconds
        }
        if let value = environment["OPENBOT_SHELL_TEST_PLAIN_SESSION_COOKIE"], !value.isEmpty {
            config.testPlainSessionCookie = value
        }
        if let value = environment["OPENBOT_SHELL_TEST_KILL_CONTENT_SECONDS"], let seconds = Double(value), seconds > 0 {
            config.killContentAfterSeconds = seconds
        }
        if let value = environment["OPENBOT_SHELL_TEST_ENTER_PROBE_URL"], let url = URL(string: value) {
            config.testEnterProbeURL = url
        }
        if let value = environment["OPENBOT_SHELL_TEST_ENTER_PROBE_AFTER_SECONDS"], let seconds = Double(value), seconds > 0 {
            config.testEnterProbeAfterSeconds = seconds
        }
        if let value = environment["OPENBOT_SHELL_TEST_TARGETS"], !value.isEmpty {
            config.testTargets = value.split(separator: "|").map(String.init)
        }
        if let value = environment["OPENBOT_SHELL_TEST_LATE_SESSION_COOKIE"], !value.isEmpty {
            config.testLateSessionCookie = value
        }
        // Built again for another server: the one-shot hooks (a reset, planted cookies, delays,
        // probes) ran at launch and must not run again; the rest (the hand-off's auto mode, dark,
        // the forced lock) still hold.
        if restarting {
            config.resetDataStore = false
            config.testSessionCookie = nil
            config.testPlainSessionCookie = nil
            config.staleSessionCookie = false
            config.testLateSessionCookie = nil
            config.testEnterProbeURL = nil
            config.testEnterProbeAfterSeconds = nil
            config.killContentAfterSeconds = nil
            config.delayFirstLoadSeconds = nil
            config.debugSheetURL = nil
        }
        #endif
        return config
    }

    /// OPENBOT_BASE_URL in the environment (test builds only) wins (tests point the app at a local server with it), then
    /// the OpenBotBaseURL key in Info.plist, then my.open.bot. Reduced to scheme, host and port.
    static func resolveBaseURL(override: String?) -> URL {
        var candidates: [String] = []
        if let value = override, !value.isEmpty { candidates.append(value) }
        if let value = Bundle.main.object(forInfoDictionaryKey: "OpenBotBaseURL") as? String { candidates.append(value) }
        for candidate in candidates {
            guard let url = URL(string: candidate), let host = url.host, !host.isEmpty,
                  var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { continue }
            components.path = ""
            components.query = nil
            components.fragment = nil
            if let origin = components.url { return origin }
        }
        return URL(string: "https://my.open.bot")!
    }

    static let selfHostedKey = "OpenBotSelfHostedOrigin"

    static func savedSelfHosted() -> URL? {
        guard let text = UserDefaults.standard.string(forKey: selfHostedKey), let url = URL(string: text),
              url.host != nil else { return nil }
        return url
    }

    /// Remembers a self-hosted OpenBot's origin, or forgets it (back to OpenBot Cloud).
    static func saveSelfHosted(_ origin: URL?) {
        if let origin = origin {
            UserDefaults.standard.set(origin.absoluteString, forKey: selfHostedKey)
        } else {
            UserDefaults.standard.removeObject(forKey: selfHostedKey)
        }
    }

    /// The web view's own data store for this server (iOS 17 `WKWebsiteDataStore(forIdentifier:)`):
    /// a stable id derived from the origin, so each server, Cloud included, keeps its cookies and
    /// storage apart, and changing server is simply another store.
    var dataStoreID: UUID { ShellConfig.dataStoreID(for: baseURL) }

    static func dataStoreID(for origin: URL) -> UUID {
        var digest = Array(SHA256.hash(data: Data(("openbot-shell-store:" + origin.absoluteString).utf8)).prefix(16))
        digest[6] = (digest[6] & 0x0F) | 0x50  // version 5-style
        digest[8] = (digest[8] & 0x3F) | 0x80  // RFC 4122 variant
        let t = (digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
                 digest[8], digest[9], digest[10], digest[11], digest[12], digest[13], digest[14], digest[15])
        return UUID(uuid: t)
    }

    var baseHost: String { baseURL.host?.lowercased() ?? "" }

    /// The base URL with a path (which may carry a query) appended.
    func url(_ pathAndQuery: String) -> URL {
        let path = pathAndQuery.hasPrefix("/") ? pathAndQuery : "/" + pathAndQuery
        return URL(string: baseURL.absoluteString + path) ?? baseURL
    }

    /// Whether `url` is on the web app's own origin.
    func isOwnOrigin(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == baseURL.scheme?.lowercased(),
              url.host?.lowercased() == baseHost else { return false }
        return effectivePort(url) == effectivePort(baseURL)
    }

    private func effectivePort(_ url: URL) -> Int {
        if let port = url.port { return port }
        return url.scheme?.lowercased() == "https" ? 443 : 80
    }
}
