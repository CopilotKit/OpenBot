// What runs inside a page a Bot uses in the person's browser, injected by chrome.scripting.executeScript into the top
// frame's ISOLATED world: the Recorder's own world, which the page's scripts can't see or change. Chrome serializes the
// function, so it uses nothing but its arguments.
//
// A read numbers the things on the page a Bot can click or type into (`e1`, `e2`, …) and keeps each element in that
// world, so a ref names the same element until the next read of the tab, and nothing about it is written into the page.

export type PageElement = {
  ref: string;
  role: string;
  name: string;
  type?: string;
};
export type PageRead = {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
};
/** Where an element is, after scrolling it into view, for a real click at its centre. */
export type Located =
  | { ok: true; x: number; y: number; name: string; editable: boolean }
  | { ok: false; why: "missing" | "password" | "covered" }
  | { ok: false; why: "renamed"; name: string };

type Op =
  | { op: "read"; max: number }
  | { op: "locate"; ref: string; expectName?: string }
  | { op: "focus"; ref: string };

/** The one function injected: `read`, `locate` or `focus`. */
export function pageAgent(command: Op): PageRead | Located | boolean {
  const scope = globalThis as unknown as {
    __openbotBotRefs?: Map<string, Element>;
  };
  const clean = (value: string | null | undefined) =>
    (value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const nameOf = (element: Element): string => {
    const aria = clean(element.getAttribute("aria-label"));
    if (aria) return aria;
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = clean(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      );
      if (text) return text;
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
    ) {
      if (
        element instanceof HTMLInputElement &&
        ["button", "submit", "reset"].includes(element.type)
      )
        return (
          clean(element.value) || (element.type === "submit" ? "Submit" : "")
        );
      const labels = element.labels ? [...element.labels] : [];
      const label = clean(labels.map((each) => each.textContent).join(" "));
      if (label) return label;
      if (element instanceof HTMLInputElement && element.type === "image")
        return clean(element.alt);
      const placeholder = clean(element.getAttribute("placeholder"));
      if (placeholder) return placeholder;
      return (
        clean(element.getAttribute("title")) ||
        clean(element.getAttribute("name"))
      );
    }
    const text = clean(
      // biome-ignore lint/performance/useDomNodeTextContent: the name as a person reads it, so hidden text stays out; textContent is the fallback.
      (element as HTMLElement).innerText ?? element.textContent,
    );
    if (text) return text;
    const image = element.querySelector("img[alt]");
    if (image) return clean(image.getAttribute("alt"));
    return clean(element.getAttribute("title"));
  };
  const roleOf = (element: Element): string => {
    const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (element instanceof HTMLInputElement) {
      const type = element.type;
      if (type === "checkbox" || type === "radio") return type;
      if (["button", "submit", "reset", "image"].includes(type))
        return "button";
      if (type === "range") return "slider";
      if (type === "search") return "searchbox";
      return "textbox";
    }
    if ((element as HTMLElement).isContentEditable) return "textbox";
    return "generic";
  };
  const isPassword = (element: Element) =>
    (element instanceof HTMLInputElement && element.type === "password") ||
    /\b(current|new)-password\b/.test(
      element.getAttribute("autocomplete") ?? "",
    );

  if (command.op === "read") {
    const usable = [
      "a[href]",
      "button",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "summary",
      "[contenteditable]:not([contenteditable='false'])",
      ...[
        "button",
        "link",
        "tab",
        "menuitem",
        "checkbox",
        "radio",
        "switch",
        "combobox",
        "searchbox",
        "textbox",
        "option",
      ].map((role) => `[role='${role}']`),
    ].join(",");
    const refs = new Map<string, Element>();
    const elements: PageElement[] = [];
    for (const element of document.querySelectorAll(usable)) {
      if (elements.length >= command.max) break;
      if (element.getClientRects().length === 0) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if ((element as HTMLButtonElement).disabled === true) continue;
      const ref = `e${elements.length + 1}`;
      refs.set(ref, element);
      const entry: PageElement = {
        ref,
        role: roleOf(element),
        name: nameOf(element),
      };
      if (element instanceof HTMLInputElement) entry.type = element.type;
      elements.push(entry);
    }
    scope.__openbotBotRefs = refs;
    return {
      url: location.href,
      title: document.title,
      text:
        // biome-ignore lint/performance/useDomNodeTextContent: the page as a person reads it, without hidden text, scripts or styles.
        document.body?.innerText ?? document.documentElement?.innerText ?? "",
      elements,
    };
  }

  const element = scope.__openbotBotRefs?.get(command.ref);
  if (!element?.isConnected) return { ok: false, why: "missing" };
  if (command.op === "focus") {
    if (document.activeElement !== element) (element as HTMLElement).focus?.();
    return document.activeElement === element;
  }
  const name = nameOf(element);
  if (command.expectName !== undefined && clean(command.expectName) !== name)
    return { ok: false, why: "renamed", name };
  if (isPassword(element)) return { ok: false, why: "password" };
  element.scrollIntoView({
    block: "center",
    inline: "center",
    behavior: "instant",
  });
  const box = element.getBoundingClientRect();
  const x = Math.round(box.left + box.width / 2);
  const y = Math.round(box.top + box.height / 2);
  const hit = document.elementFromPoint(x, y);
  if (
    !hit ||
    !(hit === element || element.contains(hit) || hit.contains(element))
  )
    return { ok: false, why: "covered" };
  const editable =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element as HTMLElement).isContentEditable;
  return { ok: true, x, y, name, editable };
}
