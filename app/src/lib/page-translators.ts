/**
 * A PAGE THE BROWSER TRANSLATED KEEPS WORKING.
 *
 * Chrome's own translation (Google Translate, also in Chrome on iOS) and Edge's rewrite the text
 * React drew: each text node is taken out of the page and the translation put in its place, in
 * `<font>` wrappers. React still holds the nodes it drew, so when it next removes one, or draws
 * something new before one (a button's spinner before its word, a line that appears), the browser
 * refuses: `NotFoundError` from `removeChild` or `insertBefore` ("The object can not be found here."
 * in WebKit), and React gives up on the screen. People on OpenBot Cloud hit the error screen this
 * way on the terms, onboarding, a channel and a Bot's page, every time on a translated page.
 *
 * React won't change for it (https://github.com/facebook/react/issues/11538, the cause being the
 * translator's: https://bugs.chromium.org/p/chromium/issues/detail?id=872770), and blocking translation
 * (`translate="no"`) would leave out the people who need it. So, as React's maintainers suggested in
 * that issue and as Vercel's own site does, `removeChild` and `insertBefore` let React carry on when
 * the node it names is no longer where it left it: there is nothing to remove, and nothing to draw
 * before. Background: https://martijnhols.nl/gists/everything-about-google-translate-crashing-react.
 *
 * Only on a page a translator has rewritten, by the marks it leaves (`pageTranslated`). Anywhere
 * else the browser refuses as it always has, so a bug of OpenBot's still throws and is reported.
 * Said once in the console when it happens.
 */

/** Whether a page translator has rewritten the page, by the marks it leaves. */
export function pageTranslated(): boolean {
  if (typeof document === "undefined") return false;
  const html = document.documentElement;
  if (
    html.classList.contains("translated-ltr") ||
    html.classList.contains("translated-rtl")
  )
    return true;
  // Google's `<font>` wrappers, and Microsoft's marks on what Edge translated.
  return (
    document.querySelector('font[style*="vertical-align"], [_msttexthash]') !==
    null
  );
}

let installed = false;
let said = false;

/** The node isn't where React left it, on a translated page: carry on. */
function movedByTranslator(node: Node | null, parent: Node): boolean {
  return node !== null && node.parentNode !== parent && pageTranslated();
}

function sayOnce() {
  if (said) return;
  said = true;
  console.warn(
    "OpenBot: this page was translated by the browser, which moved some of its text. The page carries on; text that changes may stay as it was until the page is opened again.",
  );
}

/** Before React draws anything. Once a page. */
export function surviveTranslators(): void {
  if (installed || typeof Node !== "function") return;
  installed = true;
  const { removeChild, insertBefore } = Node.prototype;
  Node.prototype.removeChild = function <T extends Node>(
    this: Node,
    child: T,
  ): T {
    if (movedByTranslator(child, this)) {
      sayOnce();
      return child;
    }
    return removeChild.call(this, child) as T;
  };
  Node.prototype.insertBefore = function <T extends Node>(
    this: Node,
    node: T,
    child: Node | null,
  ): T {
    if (movedByTranslator(child, this)) {
      sayOnce();
      return node;
    }
    return insertBefore.call(this, node, child) as T;
  };
}
