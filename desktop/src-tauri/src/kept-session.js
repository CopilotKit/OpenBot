// While the earlier OpenBot kept on this computer after its move to OpenBot Cloud is open for a
// look: a bar over its page that says what it may still do, with Back to OpenBot Cloud, which stops
// it and opens OpenBot Cloud again (`desktop_move::move_kept_back`). Injected on every load while it
// is open; the flag keeps it to once per page. The shell puts the warning in, as JSON.
(() => {
  if (window.__openbotKeptSession) return;
  window.__openbotKeptSession = true;
  const warning = __WARNING__;

  const show = () => {
    const bar = document.createElement("div");
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Earlier OpenBot");
    bar.style.cssText =
      "position:fixed;top:0;left:0;right:0;z-index:2147483647;display:flex;gap:12px;" +
      "align-items:center;padding:8px 16px;font:13px/1.4 system-ui,sans-serif;" +
      "background:#1f2937;color:#f9fafb;box-shadow:0 1px 3px rgba(0,0,0,.3)";
    const said = document.createElement("p");
    said.style.cssText = "margin:0;flex:1";
    said.textContent = warning;
    // Said when it didn't stop (on Back, or when its window closed): Back becomes Try again.
    const failed = document.createElement("p");
    failed.setAttribute("role", "alert");
    failed.style.cssText = "margin:0;font-weight:600";
    failed.hidden = true;
    const back = document.createElement("button");
    back.type = "button";
    back.textContent = "Back to OpenBot Cloud";
    back.style.cssText =
      "flex:none;padding:6px 12px;border:0;border-radius:6px;font:inherit;font-weight:600;" +
      "background:#f9fafb;color:#111827;cursor:pointer";
    window.__openbotKeptNotStopped = (text) => {
      failed.textContent = text;
      failed.hidden = false;
      back.textContent = "Try again";
      back.disabled = false;
    };
    back.addEventListener("click", () => {
      const internals = window.__TAURI_INTERNALS__;
      if (typeof internals?.invoke !== "function") return;
      back.disabled = true;
      internals
        .invoke("plugin:openbot-desktop|back_to_cloud")
        .catch((error) => {
          const text =
            typeof error === "string" ? error : error?.said || String(error);
          window.__openbotKeptNotStopped(text);
          console.error("[move] Back to OpenBot Cloud didn't go back:", error);
        });
    });
    bar.append(said, failed, back);
    document.body.prepend(bar);
    document.body.style.paddingTop = `${bar.offsetHeight}px`;
  };

  if (document.body) show();
  else document.addEventListener("DOMContentLoaded", show, { once: true });
})();
