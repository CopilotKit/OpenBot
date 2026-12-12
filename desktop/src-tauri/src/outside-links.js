// OpenBot's pages in the desktop window: a site outside OpenBot opens in the person's own browser.
//
// The window is a webview, not a browser: it refuses `window.open`, so an app's sign-in claimed in a
// new tab was "blocked", and a link to another site took the whole window there. Here every way out
// becomes a navigation, which the window's guard (`outside_links.rs`) hands to the default browser
// while this page stays. Injected on every load; the flag keeps it to once per page.
(() => {
  if (window.__openbotOutsideLinks) return;
  window.__openbotOutsideLinks = true;

  // A frame of this page loads only what the window keeps as a frame (`frame_sources` in
  // outside_links.rs). One that sends itself anywhere else, such as an artifact's page setting its
  // own `location`, is refused by the web view in place, before the window's guard is asked: on
  // macOS and Linux the guard can't tell a frame's navigation from the window's, and handed the
  // address to the person's browser. The frame fires `load` as if it had left, which is how the
  // artifact viewer knows to stop the page and say so. The window's own navigation is no frame's,
  // so a link still goes out. The policy holds for the page from when it is in the head.
  const frames = window.__openbotFrameSources;
  if (typeof frames === "string" && frames) {
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = `frame-src ${frames}`;
    const keep = () => {
      if (!document.head) return false;
      document.head.prepend(policy);
      return true;
    };
    if (!keep()) {
      const waiting = new MutationObserver(() => {
        if (keep()) waiting.disconnect();
      });
      waiting.observe(document, { childList: true, subtree: true });
    }
  }

  const loopback = (host) =>
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "[::1]" ||
    host.endsWith(".localhost");

  // Connected to an OpenBot that runs elsewhere (the shell sets this before the shim on the relay's
  // pages): only this page's own origin is OpenBot in the window. That OpenBot's own address can be
  // on this computer too (127.0.0.1 behind a port forward), and a link to it is for the browser.
  const connected = () => window.__openbotConnected === true;

  const leaves = (href) => {
    try {
      const url = new URL(href, window.location.href);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        (!loopback(url.hostname) ||
          (connected() && url.origin !== window.location.origin))
      );
    } catch {
      return false;
    }
  };

  const go = (href) =>
    (window.__openbotNavigate ?? ((to) => window.location.assign(to)))(href);

  // A tab claimed before its address is known (an app's consent) answers as a tab would: pointed
  // somewhere, it hands that address over; it reads as closed once the person is back here.
  window.open = (url) => {
    let closed = false;
    const hand = (href) => {
      const to = String(href);
      if (!to || to === "about:blank") return;
      go(to);
      if (leaves(to)) {
        window.addEventListener(
          "focus",
          () => {
            closed = true;
          },
          { once: true },
        );
      } else {
        closed = true;
      }
    };
    if (url) hand(url);
    return {
      opener: null,
      get closed() {
        return closed;
      },
      close() {
        closed = true;
      },
      focus() {},
      blur() {},
      location: {
        assign: hand,
        replace: hand,
        get href() {
          return "about:blank";
        },
        set href(to) {
          hand(to);
        },
      },
    };
  };

  // A link the system didn't open, said to the page: `openbot:link-not-opened` on its window, with
  // the address and what the system said. OpenBot's page shows it and cancels the event
  // (app/src/lib/desktop/link-not-opened.ts); the window's guard sends the same event when the
  // browser refuses a site outside OpenBot (`open_in_browser` in main.rs). A page from before that
  // leaves it uncancelled, and the console says it instead.
  const notOpened = (href, refusal) => {
    const said =
      typeof refusal === "string" ? refusal : String(refusal?.message ?? "");
    const unheard = window.dispatchEvent(
      new CustomEvent("openbot:link-not-opened", {
        detail: { url: href, said },
        cancelable: true,
      }),
    );
    if (unheard) console.warn(`OpenBot couldn't open a link: ${said}`);
  };

  // The person's browser or mail app, for an address that isn't the window's to load: a `mailto:` or
  // `tel:` link, or another address on this computer (the window's guard keeps those in the window).
  // Its answer is waited for: a refusal, or a computer with no app for the link, is said, never left
  // as a promise nobody handled. Tauri's own link scripts dropped it, so the link did nothing and the
  // page reported "Command plugin:shell|open not allowed by ACL" (PostHog, Nov 25 to Dec 12 2026).
  const openOutside = (href) => {
    const ipc = window.__TAURI_INTERNALS__;
    if (!ipc) return;
    let answer;
    try {
      answer = ipc.invoke("plugin:opener|open_url", { url: href });
    } catch (refusal) {
      notOpened(href, refusal);
      return;
    }
    Promise.resolve(answer).catch((refusal) => notOpened(href, refusal));
  };

  // The platform's keys (Apple, "Right-click on Mac"; Safari's Command-click opens a new tab). On a
  // Mac, Control-click is the secondary click: the shortcut menu and nothing else, and WKWebView
  // still sends a click with it. Command-click, or Shift-click, asks for a new tab or window. On
  // Windows and Linux, Control-click or Shift-click does. Option or Alt is a download in a browser.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);

  // A click on a link, read by those keys. Tauri's opener plugin used to read them with its own
  // script, the Windows rule everywhere and OpenBot's own pages included, so a Control-click on a
  // conversation's row on a Mac opened the person's browser at the relay's address
  // (`opener_without_link_script` in main.rs). Now:
  // - a Mac's Control-click follows nothing;
  // - a link meant for a new tab, to a site outside OpenBot, is a navigation for the window's guard
  //   to hand to the browser;
  // - a `mailto:` or `tel:` link, or another address on this computer, opens outside;
  // - OpenBot's own pages stay in this window: the click is left to the page and the window, whose
  //   new-window handler opens nothing for them.
  // The Mac's Control-click is caught first, before the page's own handlers or its router see it.
  // The rest is read last, once the page has had its say: a link the app opens itself (a Bot's link
  // to one of the person's artifacts, opened beside the conversation) is already taken.
  const linkOf = (event) =>
    event.button === 0 && event.target instanceof Element
      ? event.target.closest("a[href]")
      : null;
  window.addEventListener(
    "click",
    (event) => {
      if (mac && event.ctrlKey && !event.metaKey && linkOf(event))
        event.preventDefault();
    },
    true,
  );
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const link = linkOf(event);
    if (!link || event.altKey) return;
    const elsewhere =
      link.target === "_blank" ||
      event.shiftKey ||
      (mac ? event.metaKey : event.ctrlKey);
    if (!elsewhere) return;
    let url;
    try {
      url = new URL(link.href, window.location.href);
    } catch {
      return;
    }
    if (url.protocol === "mailto:" || url.protocol === "tel:") {
      event.preventDefault();
      openOutside(url.href);
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    if (url.origin === window.location.origin) return;
    event.preventDefault();
    if (leaves(url.href)) go(url.href);
    else openOutside(url.href);
  });
})();
