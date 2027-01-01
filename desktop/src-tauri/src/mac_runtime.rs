//! The oldest macOS the native runtime runs on. The app itself opens on the regular app's oldest
//! macOS; the backend and Computer it downloads are built for this one
//! (`scripts/native_mac_macho.rb` reads the same file), so on an older Mac they are never
//! downloaded or started, and setup says what is needed (`win::Blocker::MacosTooOld`).

use crate::Problem;
use openbot_desktop_lib::onepassword::helper::{at_least, macos_version};

const MINIMUM: &str = include_str!("../native-runtime-macos-minimum.txt");

pub(crate) const NEEDS_NEWER: &str =
    "This version of OpenBot needs macOS 15 or later on this Mac. \
     Update macOS in System Settings, then open OpenBot again.";

/// Whether this Mac is older than the runtime needs. False when its version can't be read, and on
/// Windows.
pub(crate) fn too_old() -> bool {
    version().is_some_and(|version| !at_least(&version, MINIMUM.trim()))
}

/// Refused on a Mac too old for the runtime.
pub(crate) fn supported() -> Result<(), Problem> {
    if too_old() {
        return Err(Problem::refusal(NEEDS_NEWER));
    }
    Ok(())
}

#[cfg(not(test))]
fn version() -> Option<String> {
    macos_version()
}

#[cfg(test)]
thread_local! {
    static FOR_TEST: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn version() -> Option<String> {
    FOR_TEST.with_borrow(Clone::clone).or_else(macos_version)
}

/// The macOS this test's thread runs on, as far as `too_old` knows. For `native_lifecycle_tests`,
/// so only where those are compiled.
#[cfg(all(
    test,
    any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )
))]
pub(crate) fn set_for_test(version: &str) {
    FOR_TEST.set(Some(version.to_owned()));
}
