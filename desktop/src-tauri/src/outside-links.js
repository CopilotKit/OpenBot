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

  // A link meant for a new tab, to a site outside OpenBot.
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const link = event.target.closest("a[href]");
      if (link?.target !== "_blank" || !leaves(link.href)) return;
      event.preventDefault();
      go(link.href);
    },
    true,
  );
})();
