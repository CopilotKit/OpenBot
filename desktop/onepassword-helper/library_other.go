//go:build !darwin

package main

// checkLibrary runs before the SDK client is created. Only macOS has a library check: there the
// signed helper turns off the system's own check (library_darwin.go). Other platforms have no
// such check here, so the SDK loads 1Password's library without its signature being checked.
func checkLibrary() error { return nil }
