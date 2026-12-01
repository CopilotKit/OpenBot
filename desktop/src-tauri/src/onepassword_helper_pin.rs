// Shared with `build.rs` (`include!`), which pins the 1Password helper with it when the app is built.

/// The 1Password helper a build pins: its file, and the SHA-256 of its bytes as lowercase hex.
///
/// `setting` is `OPENBOT_ONEPASSWORD_HELPER`. Unset is a build with no helper: `Ok(None)`. Exactly
/// `1` pins `openbot-1password` (`.exe` for a Windows target) in `folder`. Any other value is an
/// error, never a quiet build with no pin: `true` or ` 1` once dropped the pin while the resources
/// overlay still bundled the helper, so the app carried a helper it would never offer.
pub fn onepassword_helper_pin(
    setting: Option<&std::ffi::OsStr>,
    folder: &std::path::Path,
    windows: bool,
) -> Result<Option<(std::path::PathBuf, String)>, String> {
    let Some(setting) = setting else {
        return Ok(None);
    };
    if setting != "1" {
        return Err(format!(
            "OPENBOT_ONEPASSWORD_HELPER must be unset or exactly 1, not {setting:?}"
        ));
    }
    let path = folder.join(format!(
        "openbot-1password{}",
        if windows { ".exe" } else { "" }
    ));
    use sha2::Digest;
    let mut file = std::fs::File::open(&path).map_err(|error| {
        format!(
            "OPENBOT_ONEPASSWORD_HELPER=1 needs {}: {error}",
            path.display()
        )
    })?;
    let mut hasher = sha2::Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|error| {
        format!(
            "the 1Password helper at {} could not be read: {error}",
            path.display()
        )
    })?;
    Ok(Some((path, format!("{:x}", hasher.finalize()))))
}

#[cfg(test)]
mod tests {
    use super::onepassword_helper_pin;
    use std::ffi::OsStr;
    use std::path::PathBuf;

    /// A fresh folder for one test, holding the two helper names with different bytes.
    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("openbot-helper-pin-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("openbot-1password"), b"mac helper").unwrap();
        std::fs::write(folder.join("openbot-1password.exe"), b"windows helper").unwrap();
        folder
    }

    #[test]
    fn an_unset_setting_pins_nothing() {
        let folder = folder("unset");
        assert_eq!(onepassword_helper_pin(None, &folder, false), Ok(None));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn exactly_1_pins_the_targets_helper_by_the_sha256_of_its_bytes() {
        let folder = folder("one");
        // sha256("mac helper") and sha256("windows helper").
        assert_eq!(
            onepassword_helper_pin(Some(OsStr::new("1")), &folder, false),
            Ok(Some((
                folder.join("openbot-1password"),
                "69956ec4a8893ee71bad428544d7e05f163baf017075d0ae4d9369f95241a780".to_owned()
            )))
        );
        assert_eq!(
            onepassword_helper_pin(Some(OsStr::new("1")), &folder, true),
            Ok(Some((
                folder.join("openbot-1password.exe"),
                "c71d7197fac5bf135e8b995f7f7255d38f597c0fb2d36724e7283519da096628".to_owned()
            )))
        );
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn any_other_setting_is_refused_rather_than_dropping_the_pin() {
        let folder = folder("other");
        for value in ["true", " 1", "1 ", "0", "", "yes"] {
            let error =
                onepassword_helper_pin(Some(OsStr::new(value)), &folder, false).expect_err(value);
            assert!(error.contains(&format!("{value:?}")), "{error}");
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_missing_helper_is_refused_naming_its_path() {
        let folder = folder("missing");
        std::fs::remove_file(folder.join("openbot-1password")).unwrap();
        let error = onepassword_helper_pin(Some(OsStr::new("1")), &folder, false).unwrap_err();
        assert!(
            error.starts_with(&format!(
                "OPENBOT_ONEPASSWORD_HELPER=1 needs {}:",
                folder.join("openbot-1password").display()
            )),
            "{error}"
        );
        std::fs::remove_dir_all(&folder).unwrap();
    }

    /// build.rs is not compiled for tests, so this checks that it pins through this function and
    /// hands the digest to the app under the name `onepassword::helper::pinned` reads.
    #[test]
    fn build_rs_pins_the_helper_through_this_function() {
        let build = include_str!("../build.rs");
        assert!(build.contains("include!(\"src/onepassword_helper_pin.rs\");"));
        assert!(build.contains("onepassword_helper_pin(\n"));
        assert!(build.contains("cargo:rustc-env=OPENBOT_ONEPASSWORD_HELPER_SHA256={digest}"));
        let helper = include_str!("onepassword/helper.rs");
        assert!(helper.contains("option_env!(\"OPENBOT_ONEPASSWORD_HELPER_SHA256\")"));
    }
}
