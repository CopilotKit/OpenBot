/// The line right above `item` (which starts with its newline), where its own `cfg` sits.
fn attribute_above<'a>(code: &'a str, item: &str) -> &'a str {
    let at = code
        .find(item)
        .unwrap_or_else(|| panic!("`{item}` is not in the source"));
    code[..at].lines().last().unwrap_or_default().trim()
}

/**
Decision 9A: OpenBot Self-Contained (scv2) replaces Regular (scv1) where it runs. A native build
(`cfg(openbot_native)`) carries none of Regular's own Start, install, engine wake, early
downloads, Podman go-ahead, engine move, machine resize or release update: each is compiled out,
and its command answers `regular_removed`. Only the move from scv1 reaches scv1's code there.
Every other build keeps Regular as it is.
*/
#[test]
fn a_native_build_compiles_out_regulars_start_setup_and_update() {
    let code = include_str!("main.rs");
    for regular in [
        "async fn start_stack_now<",
        "async fn upgrade_and_start_now(",
        "async fn put_back_interrupted_upgrade(",
        "async fn heal_installation_engine<",
        "fn move_steps(",
        "fn remove_superseded_images<",
        "fn own_containers_up(",
    ] {
        let above = attribute_above(code, &format!("\n{regular}"));
        assert!(
            above.contains("#[cfg(not(openbot_native))]"),
            "a native build still compiles in Regular's `{regular}`: {above}"
        );
    }
    // The move from scv1 is what a native build keeps of it, never gated out.
    for kept in [
        "\npub(crate) async fn scv1_export_session(",
        "\nfn remove_scv1(",
        "\nfn stop_scv1(",
    ] {
        let move_code = include_str!("desktop_scv1_move.rs");
        let above = attribute_above(move_code, kept);
        assert!(
            !above.contains("openbot_native"),
            "the move's `{kept}` must stay in a native build: {above}"
        );
    }
    // And the build marks only the two targets Self-Contained runs on as native.
    let build = include_str!("../build.rs");
    assert!(build.contains(r#"("macos", "aarch64") | ("windows", "x86_64")"#));
    assert!(build.contains("cargo:rustc-cfg=openbot_native\""));
}
