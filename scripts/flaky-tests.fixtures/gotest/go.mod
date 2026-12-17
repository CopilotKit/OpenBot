// Run by scripts/flaky-tests-runners.test.ts through `go test` under scripts/flaky-tests.ts
// (`--rerun go`), never by the 1Password helper's suite: a module of its own with no dependencies.
module example.com/flakytestsfixture

go 1.26.0
