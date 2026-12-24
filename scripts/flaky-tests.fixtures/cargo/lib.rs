//! Run by scripts/flaky-tests-runners.test.ts through `cargo test` under scripts/flaky-tests.ts
//! (`--rerun cargo`), never by the desktop's suite. FLAKY_FIXTURE_DIR names a folder that is empty when the run starts: the flaky
//! test fails on its first go, leaves a mark there, and passes on its retry. FIXTURE_CASE picks
//! which tests fail: `flaky`, `broken`, or both.

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    fn case(name: &str) -> bool {
        std::env::var("FIXTURE_CASE")
            .unwrap_or_default()
            .split(',')
            .any(|picked| picked == name)
    }

    #[test]
    fn fails_once_then_passes() {
        if !case("flaky") {
            return;
        }
        let mark = PathBuf::from(std::env::var("FLAKY_FIXTURE_DIR").unwrap()).join("nextest-flaky");
        if !mark.exists() {
            std::fs::write(&mark, "failed once").unwrap();
            panic!("the first go fails");
        }
    }

    #[test]
    fn always_fails() {
        if case("broken") {
            assert_eq!(1, 2, "the thing it checks");
        }
    }

    #[test]
    fn passes() {}
}
