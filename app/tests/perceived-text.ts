/**
 * WHAT A PERSON READS OF A NODE: its text without what is hidden from them (`aria-hidden`).
 *
 * A raw `textContent` also reads the decorations beside a name: an avatar's initials, a provider's
 * letter where its logo would go. Those draw on their own clock (a lazily loaded mark shows its empty
 * placeholder on one render and its letter on the next), so a test that compared two renders' raw
 * text failed now and then on "OOpenAI" against "OpenAI", though a person saw the same card both
 * times (CI, 15 Dec 2026). Compare what a person reads, and assert on roles and names elsewhere.
 */
export function perceivedText(node: Element): string {
  const copy = node.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll(
    '[aria-hidden="true"], [aria-hidden=""]',
  ))
    hidden.remove();
  return copy.textContent ?? "";
}
