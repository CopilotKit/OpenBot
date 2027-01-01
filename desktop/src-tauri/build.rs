fn main() {
    // Cargo resolves RUSTC for build scripts, but does not promise it at test runtime. Tests
    // compile native command fixtures using this toolchain, independent of fake-engine PATHs.
    let compiler = std::env::var_os("RUSTC").expect("Cargo supplies RUSTC to build scripts");
    let tool_path = std::env::var_os("PATH").expect("Cargo build needs a tool PATH");
    let compiler = std::path::PathBuf::from(compiler);
    let compiler = if compiler.is_absolute() {
        compiler
    } else if compiler.components().count() > 1 {
        std::env::current_dir().unwrap().join(compiler)
    } else {
        std::env::split_paths(&tool_path)
            .flat_map(|directory| {
                [
                    directory.join(&compiler),
                    directory.join(format!(
                        "{}{}",
                        compiler.display(),
                        std::env::consts::EXE_SUFFIX
                    )),
                ]
            })
            .find(|candidate| candidate.is_file())
            .expect("Cargo's compiler must resolve on its build PATH")
    };
    println!("cargo:rustc-env=OPENBOT_TEST_RUSTC={}", compiler.display());
    println!(
        "cargo:rustc-env=OPENBOT_TEST_TOOL_PATH={}",
        tool_path.to_string_lossy()
    );
    println!("cargo:rerun-if-env-changed=RUSTC");
    println!("cargo:rerun-if-env-changed=PATH");
    build_identity();
    bundled_cli();
    native_parts_policy();
    onepassword_helper();
    pin_deployment();
    // The one way the OpenBot app's own page reaches the shell: an inline plugin whose commands get
    // permissions of their own, granted at runtime to the exact owned app origin. App commands stay
    // out of a remote page's reach.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin(
                "openbot-intelligence",
                tauri_build::InlinedPlugin::new().commands(&["watch", "open"]),
            )
            // Settings → This computer: the Status window's facts and actions, from the app. And
            // the update banner, which reads what the shell found in its update feed.
            .plugin(
                "openbot-desktop",
                tauri_build::InlinedPlugin::new().commands(&[
                    "appearance",
                    "status",
                    "restart",
                    "stop",
                    "intelligence",
                    // The licence banner: when the local backend's evaluation licence ends, and
                    // Renew, with the agreement and the CopilotKit sign-in it may need.
                    "licence",
                    "renew_licence",
                    "licence_terms",
                    "licence_sign_in",
                    "update_offer",
                    "check_update",
                    "dismiss_update",
                    "install_update",
                    // Dictation's and narration's speech recognition, on this computer. See `src/speech.rs`.
                    "speech_available",
                    "speech_start",
                    "speech_stop",
                    "speech_abort",
                    // Open log folder: the shell's own log folder. See `src/logging.rs`.
                    "open_logs",
                    // The page's own problems as they happen, for Get Troubleshooting Logs…. See
                    // `src/page_problems.rs`.
                    "record_problem",
                    // The web app's Get troubleshooting logs: the menus' file, saved and shown.
                    "save_logs",
                    // A Bot's notification, opening OpenBot at a page when clicked. See `src/notice.rs`.
                    "notify",
                    // Settings' AI model row, and its Change. See `src/ai_connection.rs`.
                    "ai_connection",
                    "change_ai_connection",
                    // The AI connection changed in the app with no stop: the sign-ins that run
                    // here, and the one engine a connection needs. See `src/ai_connection.rs`.
                    "ai_providers",
                    "begin_plan_sign_in",
                    "finish_plan_sign_in",
                    "cancel_plan_sign_in",
                    "begin_provider_sign_in",
                    "finish_provider_sign_in",
                    "cancel_provider_sign_in",
                    // A provider's redirect caught on this computer for OpenBot Cloud's sign-in.
                    // See `src/sign_in_redirect.rs`.
                    "begin_sign_in_redirect",
                    "await_sign_in_redirect",
                    "cancel_sign_in_redirect",
                    "prepare_ai_connection",
                    "settle_ai_connection",
                    // Settings' Share usage data. See `src/usage_data.rs`.
                    "usage_data",
                    "set_usage_data",
                    // Ctrl+Q in the window on Windows. See `src/quit-shortcut.js`.
                    "quit",
                    // Back to OpenBot Cloud, from the bar over the earlier OpenBot kept here while
                    // it is open for a look. See `src/kept-session.js`.
                    "back_to_cloud",
                    // Settings' Earlier OpenBot on this computer: what it shows, Open, Remove and
                    // Try again. See `src/desktop_move.rs`.
                    "earlier_openbot",
                    "open_earlier",
                    "remove_earlier",
                    "stop_earlier",
                    // The zoom keys no menu carries. See `src/zoom-shortcut.js`.
                    "zoom",
                    // Where OpenBot runs, and Settings' Sign out, Change and the organisation
                    // picked, for an app connected to an OpenBot that runs elsewhere. See
                    // `src/desktop_connected.rs`.
                    "connection",
                    "sign_out",
                    // The page refused as not signed in: the desktop decides whether the sign-in
                    // has really ended, and keeps it unless OpenBot itself refused it.
                    "sign_in_refused",
                    // The window signed in at OpenBot's own origin: its sign-in screen signs in in
                    // the person's browser, and its page says whether the code traded for the
                    // window's session cookie. See `src/connected/window.rs`.
                    "sign_in_with_browser",
                    "window_sign_in_failed",
                    "window_signed_in",
                    // The window's own page opens one of its own addresses (a hosted sign-in
                    // renewal) in the person's browser. Its own origin only.
                    "open_in_browser",
                    "change_connection",
                    "set_organization",
                    // Settings' Move to OpenBot Cloud. See `src/desktop_move.rs`.
                    "move_to_cloud",
                    // Fill a sign-in request from the person's 1Password: whether this desktop
                    // can, and the fill, which answers only how the sign-in went. See
                    // `src/onepassword/` and `src/desktop_onepassword.rs`.
                    "onepassword_available",
                    "onepassword_fill",
                    // A file the page downloaded, shown in Finder or File Explorer: only one this
                    // window saved, by its number. See `src/downloads.rs`.
                    "show_download",
                    // A file the page read itself, saved in Downloads by this app. See
                    // `src/downloads.rs`.
                    "save_download",
                    // Settings' Coding agents: Claude Code, Codex and Cursor kept in step on a
                    // schedule. See `src/desktop_agent_sync.rs`.
                    "agent_sync",
                    "set_agent_sync",
                    "sync_agents_now",
                ]),
            ),
    )
    .expect("the Tauri build failed")
}

/**
The native parts policy compiled into Desktop (`native_parts::PartsPolicy::compiled`).

Always emits `OPENBOT_NATIVE_PARTS_POLICY_PATH`, a file in `OUT_DIR` that the app includes with
`include_bytes!`, and `OPENBOT_NATIVE_PARTS_POLICY_SHA256`, its digest. With no policy configured
the file is empty and the digest is empty: not a native build.

A native build names its policy with `OPENBOT_NATIVE_PARTS_POLICY` (a path) and its SHA-256 with
`OPENBOT_NATIVE_PARTS_POLICY_SHA256`. The build checks the digest and the policy's shape (kind,
version, provider, this target, at least one key unless `ci_no_keys`); the app parses it strictly
at run time (`PartsPolicy::from_bytes`). A policy with `proof_root_ca` builds only with
`OPENBOT_NATIVE_PROOF_BUILD=1`, and that flag builds only with such a policy. The flag also sets
`cfg(openbot_native_proof)` and the version's `-proof` suffix (`build_identity`). Spec §9.4.
*/
fn native_parts_policy() {
    use sha2::{Digest, Sha256};
    const POLICY: &str = "OPENBOT_NATIVE_PARTS_POLICY";
    const POLICY_SHA256: &str = "OPENBOT_NATIVE_PARTS_POLICY_SHA256";
    for name in [POLICY, POLICY_SHA256, PROOF_BUILD] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    println!("cargo:rustc-check-cfg=cfg(openbot_native_proof)");
    println!("cargo:rustc-check-cfg=cfg(openbot_native)");
    let proof = proof_build();
    let out =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo supplies OUT_DIR"));
    let path = out.join("native-parts-policy.json");
    let (bytes, digest) = match std::env::var_os(POLICY) {
        None => {
            assert!(
                std::env::var_os(POLICY_SHA256).is_none(),
                "{POLICY_SHA256} needs {POLICY}"
            );
            assert!(!proof, "{PROOF_BUILD}=1 needs a proof parts policy");
            (Vec::new(), String::new())
        }
        Some(source) => {
            println!("cargo:rerun-if-changed={}", source.to_string_lossy());
            let bytes = std::fs::read(&source).unwrap_or_else(|error| {
                panic!(
                    "could not read the native parts policy {}: {error}",
                    source.to_string_lossy()
                )
            });
            let digest = format!("{:x}", Sha256::digest(&bytes));
            assert_eq!(
                std::env::var(POLICY_SHA256).ok().as_deref(),
                Some(digest.as_str()),
                "{POLICY_SHA256} must be the SHA-256 of {POLICY}"
            );
            check_native_parts_policy(&bytes, proof);
            native_only_build();
            (bytes, digest)
        }
    };
    // Rewrite only on a change, so an unchanged policy does not recompile the app.
    if std::fs::read(&path).ok().as_deref() != Some(bytes.as_slice()) {
        std::fs::write(&path, &bytes).unwrap_or_else(|error| {
            panic!(
                "could not write the native parts policy {}: {error}",
                path.display()
            )
        });
    }
    println!(
        "cargo:rustc-env=OPENBOT_NATIVE_PARTS_POLICY_PATH={}",
        path.display()
    );
    println!("cargo:rustc-env=OPENBOT_NATIVE_PARTS_POLICY_SHA256={digest}");
    if proof {
        println!("cargo:rustc-env={PROOF_BUILD}=1");
        println!("cargo:rustc-cfg=openbot_native_proof");
    }
}

/**
A native build for a target that runs OpenBot Self-Contained (Apple Silicon Mac, 64-bit Windows):
`cfg(openbot_native)`. Self-Contained replaces Regular (scv1) there, so such a build carries none
of Regular's own Start, setup or update: the only way into scv1's code is the move from it
(`desktop_scv1_move`). Every other build (Linux, Intel Mac, any build without a policy) keeps
Regular as it is. The target's, not `cfg!`: a build script is compiled for the machine building.
*/
fn native_only_build() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if matches!(
        (os.as_str(), arch.as_str()),
        ("macos", "aarch64") | ("windows", "x86_64")
    ) {
        println!("cargo:rustc-cfg=openbot_native");
    }
}

/// A proof build (spec §9.4): local proof feed only, never shipped.
const PROOF_BUILD: &str = "OPENBOT_NATIVE_PROOF_BUILD";

fn proof_build() -> bool {
    match std::env::var(PROOF_BUILD).as_deref() {
        Err(std::env::VarError::NotPresent) => false,
        Ok("1") => true,
        _ => panic!("{PROOF_BUILD} must be unset or 1"),
    }
}

/// The shape a policy needs before it is compiled in. The app's strict parse checks the rest.
fn check_native_parts_policy(bytes: &[u8], proof: bool) {
    let policy: serde_json::Value =
        serde_json::from_slice(bytes).expect("the native parts policy must be JSON");
    let field = |name: &str| policy.get(name);
    assert_eq!(
        field("kind").and_then(serde_json::Value::as_str),
        Some("openbot-native-parts-policy"),
        "the native parts policy has the wrong kind"
    );
    assert_eq!(
        field("version").and_then(serde_json::Value::as_u64),
        Some(1),
        "the native parts policy must be version 1"
    );
    assert!(
        matches!(
            field("provider").and_then(serde_json::Value::as_str),
            Some("embedded-postgres" | "pglite")
        ),
        "the native parts policy names an unknown provider"
    );
    let target = std::env::var("TARGET").expect("Cargo supplies TARGET");
    assert_eq!(
        field("host_target").and_then(serde_json::Value::as_str),
        Some(target.as_str()),
        "the native parts policy is for a different target"
    );
    let keys = field("keys")
        .and_then(serde_json::Value::as_array)
        .expect("the native parts policy needs a key list");
    let ci_no_keys = field("ci_no_keys") == Some(&serde_json::Value::Bool(true));
    assert!(
        !keys.is_empty() || ci_no_keys,
        "the native parts policy needs at least one signing key"
    );
    assert!(
        field("proof_root_ca").is_none() || proof,
        "a native parts policy with proof_root_ca builds only with {PROOF_BUILD}=1"
    );
    // And the reverse: the proof-only code compiles in only with a proof policy, never with a
    // release or CI one.
    assert!(
        !proof || field("proof_root_ca").is_some_and(serde_json::Value::is_string),
        "{PROOF_BUILD}=1 needs a proof parts policy (one with proof_root_ca)"
    );
}

/**
What "About OpenBot" says about this build: the commit, whether the tree had uncommitted changes,
the branch, and when it was built.

Several worktrees build this app on one machine, and the window looks the same from all of them,
so which one is running is otherwise a guess. Rerun on every source change, or the time and the
dirty mark would be those of whenever this script last happened to run.
*/
fn build_identity() {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    let commit = git(&["rev-parse", "--short", "HEAD"])
        .filter(|commit| !commit.is_empty())
        .unwrap_or_else(|| "unknown".into());
    let dirty = git(&["status", "--porcelain", "--untracked-files=no"])
        .is_some_and(|changes| !changes.is_empty());
    let branch = git(&["branch", "--show-current"]).unwrap_or_default();
    let built = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or_default();
    println!("cargo:rerun-if-env-changed={PROOF_BUILD}");
    println!(
        "cargo:rustc-env=OPENBOT_BUILD_COMMIT={commit}{}{}",
        if dirty { "-dirty" } else { "" },
        if proof_build() { "-proof" } else { "" }
    );
    println!("cargo:rustc-env=OPENBOT_BUILD_BRANCH={branch}");
    println!("cargo:rustc-env=OPENBOT_BUILD_TIME={built}");
    // A commit moves the branch's ref; staging changes the index. Both are under the git dir, which
    // for a worktree is not `.git` in the checkout.
    for path in ["HEAD", "index"] {
        if let Some(path) = git(&["rev-parse", "--git-path", path]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    if let Some(reference) = git(&["symbolic-ref", "-q", "HEAD"]) {
        if let Some(path) = git(&["rev-parse", "--git-path", &reference]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=../src");
}

// `cli_release::pinned_release_in`, the one reading of which Intelligence a CLI build installs.
include!("src/cli_release.rs");

/**
The Intelligence CLI a build carries inside the app, pinned to the bytes it was built with.

Only with `OPENBOT_BUNDLED_CLI=1`, from `cli-bundle/` beside this file: `runtime/node` and
`cli/index.js` (and the CLI's `node_modules`), which `tauri.bundled-cli.conf.json` copies into the
app's resources. Their digests are compiled in, so the app runs exactly these files and nothing put
there afterwards. Every other build has no bundled CLI. See `local_eval::bundled_cli`.
*/
fn bundled_cli() {
    println!("cargo:rerun-if-env-changed=OPENBOT_BUNDLED_CLI");
    if std::env::var("OPENBOT_BUNDLED_CLI").as_deref() != Ok("1") {
        return;
    }
    let root = std::path::Path::new("cli-bundle");
    // The target's, not `cfg!(windows)`: a build script is compiled for the machine building, so
    // a Windows app built on a Mac would otherwise pin a `node` that is not there.
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let node = format!("node{}", if windows { ".exe" } else { "" });
    for (variable, path) in [
        (
            "OPENBOT_BUNDLED_CLI_PROGRAM_SHA256",
            root.join("runtime").join(node),
        ),
        (
            "OPENBOT_BUNDLED_CLI_ENTRY_SHA256",
            root.join("cli").join("index.js"),
        ),
    ] {
        use sha2::Digest;
        let mut file = std::fs::File::open(&path).unwrap_or_else(|error| {
            panic!("OPENBOT_BUNDLED_CLI=1 needs {}: {error}", path.display())
        });
        let mut hasher = sha2::Sha256::new();
        std::io::copy(&mut file, &mut hasher).expect("the bundled CLI could not be read");
        println!("cargo:rustc-env={variable}={:x}", hasher.finalize());
        println!("cargo:rerun-if-changed={}", path.display());
    }
    // The Intelligence release the bundled CLI installs, so the app can tell a local Intelligence
    // that an older app installed is behind it (`local_eval::update_due`). A CLI built without a
    // pin names none, and then nothing is updated.
    let entry = std::fs::read(root.join("cli").join("index.js"))
        .expect("the bundled CLI could not be read");
    match pinned_release_in(&String::from_utf8_lossy(&entry)) {
        Some(release) => println!("cargo:rustc-env=OPENBOT_BUNDLED_CLI_INTELLIGENCE={release}"),
        None => println!(
            "cargo:warning=the bundled CLI is not pinned to an Intelligence release, so a local \
             Intelligence an older app installed is not updated"
        ),
    }
}

// `onepassword_helper_pin::onepassword_helper_pin`, which reads the setting and the helper's digest.
include!("src/onepassword_helper_pin.rs");

/**
The 1Password helper a build carries inside the app, pinned to the bytes it was built with.

Only with `OPENBOT_ONEPASSWORD_HELPER=1`, from `onepassword-helper/` beside this file, which
`tauri.onepassword-helper.conf.json` copies into the app's resources. Unset means no helper; any
other value stops the build, so the overlay can never bundle a helper the app does not pin. The
helper is one program and writes no library to disk; the only library it loads is part of
1Password itself, so there is nothing else to pin. See `onepassword::helper::pinned`.
*/
fn onepassword_helper() {
    println!("cargo:rerun-if-env-changed=OPENBOT_ONEPASSWORD_HELPER");
    // The target's, not `cfg!(windows)`, as for the bundled CLI.
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    let setting = std::env::var_os("OPENBOT_ONEPASSWORD_HELPER");
    let pin = onepassword_helper_pin(
        setting.as_deref(),
        std::path::Path::new("onepassword-helper"),
        windows,
    );
    match pin {
        Ok(None) => {}
        Ok(Some((path, digest))) => {
            println!("cargo:rustc-env=OPENBOT_ONEPASSWORD_HELPER_SHA256={digest}");
            println!("cargo:rerun-if-changed={}", path.display());
        }
        Err(error) => panic!("{error}"),
    }
}

/// Compile in the deployment named by `OPENBOT_PINNED_DEPLOYMENT`, when there is one.
///
/// A public release follows the newest published deployment. An internal or candidate installer
/// is built to try one exact deployment, which has no public release to fetch, so it carries that
/// deployment's image manifest inside the binary. The variable holds the path of that manifest. An
/// unset or empty variable is a public build, and nothing is written.
fn pin_deployment() {
    println!("cargo:rustc-check-cfg=cfg(openbot_pinned)");
    println!("cargo:rerun-if-env-changed=OPENBOT_PINNED_DEPLOYMENT");
    let Some(path) = std::env::var_os("OPENBOT_PINNED_DEPLOYMENT").filter(|path| !path.is_empty())
    else {
        return;
    };
    let path = std::path::PathBuf::from(path);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT names {}, which could not be read: {error}",
            path.display()
        )
    });
    let manifest: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|error| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT names {}, which is not JSON: {error}",
            path.display()
        )
    });
    if !manifest["version"].is_string() {
        panic!(
            "the pinned deployment manifest {} has no string `version`",
            path.display()
        );
    }
    let commit = manifest["commit"]
        .as_str()
        .filter(|commit| commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_else(|| {
            panic!(
                "the pinned deployment manifest {} needs `commit` to be a full 40-character hex commit",
                path.display()
            )
        });
    let compiled = compiled_commit();
    if commit != compiled {
        panic!(
            "the pinned deployment manifest {} has `commit` {commit}, but this build compiles {compiled}; \
             a pinned installer must be built from the commit its release was cut from",
            path.display()
        );
    }
    let images = manifest["images"]
        .as_object()
        .filter(|images| !images.is_empty())
        .unwrap_or_else(|| {
            panic!(
                "the pinned deployment manifest {} needs `images` to be an object naming each image",
                path.display()
            )
        });
    for (name, image) in images {
        let reference = image["reference"].as_str().unwrap_or_default();
        if !pinned_by_digest(reference) {
            panic!(
                "the pinned deployment manifest {} has `images.{name}.reference` {reference:?}, \
                 which is not pinned by digest (`<image>@sha256:<64 hex>`)",
                path.display()
            );
        }
    }
    let out =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo supplies OUT_DIR"));
    std::fs::copy(&path, out.join("pinned-images.json")).unwrap_or_else(|error| {
        panic!(
            "could not copy the pinned deployment manifest {} into the build: {error}",
            path.display()
        )
    });
    println!("cargo:rerun-if-changed={}", path.display());
    println!("cargo:rustc-env=OPENBOT_PINNED_COMMIT={commit}");
    println!("cargo:rustc-cfg=openbot_pinned");
}

/// Whether an image reference names its image by digest, as images.yml publishes it.
fn pinned_by_digest(reference: &str) -> bool {
    reference
        .split_once("@sha256:")
        .is_some_and(|(image, digest)| {
            !image.is_empty()
                && digest.len() == 64
                && digest
                    .chars()
                    .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
        })
}

/// The full commit being compiled, asked of git. Only a pinned build needs it, so only a pinned
/// build fails without git.
fn compiled_commit() -> String {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    let commit = git(&["rev-parse", "HEAD"]).unwrap_or_else(|| {
        panic!(
            "OPENBOT_PINNED_DEPLOYMENT is set, and git could not say which commit is being built; \
             a pinned installer is built from a git checkout of the commit its release was cut from"
        )
    });
    // Check again when the checkout moves to another commit, not only when the manifest changes.
    for file in [
        git(&["rev-parse", "--git-path", "HEAD"]),
        git(&["symbolic-ref", "-q", "HEAD"])
            .and_then(|branch| git(&["rev-parse", "--git-path", &branch])),
    ]
    .into_iter()
    .flatten()
    {
        println!("cargo:rerun-if-changed={file}");
    }
    commit
}
