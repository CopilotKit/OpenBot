// The Mac's "Reduce transparency" on OpenBot's page, which WKWebView never tells it (WebKit has no
// `prefers-reduced-transparency`). The window sets `__openbotReduceTransparency` to what macOS says
// before each run of this script (`reduce_transparency.rs`), and the page's styles draw their glass
// opaque while its root carries `data-reduce-transparency`.
(() => {
  const apply = () => {
    const root = document.documentElement;
    if (!root) return false;
    root.toggleAttribute(
      "data-reduce-transparency",
      window.__openbotReduceTransparency === true,
    );
    return true;
  };
  // As a page starts loading it may have no root yet: the setting is applied once it has one,
  // and then as it stands, so a change that arrived in between is the one kept.
  if (!apply()) {
    document.addEventListener("readystatechange", apply, { once: true });
  }
})();
