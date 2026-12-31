/** The page bot-page-focus-browser.test.tsx puts above the message box: a map to press, and a field. */
export const PAGE_MARKUP =
  '<div id="map" tabindex="0" style="height:100px;background:#9cf">Map</div><input id="stop" aria-label="Stop">';

/**
 * A page that does all of these by itself as it loads, with nobody in it: each has to work still, only
 * without the focus. What came of it is written in its `<output>`.
 */
export const WORKS_ALONE = `(function () {
  var stop = document.getElementById("stop"), did = {};
  var add = function (name) { var made = document.createElement(name); document.body.append(made); return made; };
  stop.value = "Rome"; stop.select(); did.selected = stop.selectionEnd - stop.selectionStart;
  var button = add("button"); button.onclick = function () { did.clicked = true; }; button.click();
  var check = add("input"); check.type = "checkbox"; check.id = "check";
  var label = add("label"); label.htmlFor = "check"; label.click(); did.checked = check.checked;
  var closed = add("dialog"); closed.showModal(); closed.close("done"); did.closed = !closed.open && closed.returnValue === "done";
  var popover = add("div"); popover.popover = "manual"; popover.showPopover(); did.popover = popover.matches(":popover-open");
  var dialog = add("dialog"); dialog.append(document.createElement("button")); dialog.showModal(); did.dialog = dialog.matches(":modal");
  did.inert = document.querySelectorAll("[inert]").length;
  var said = document.createElement("output"); said.id = "did"; said.textContent = JSON.stringify(did); document.body.append(said);
})();`;

/** What its script does with the focus, each a way real pages do it. */
export const PAGE_SCRIPTS = {
  /** A field that comes back whenever it loses the focus, at once. */
  "comes back at once":
    'var stop = document.getElementById("stop"); stop.addEventListener("blur", function () { stop.focus(); });',
  /** The same, once the browser has moved the focus. */
  "comes back after":
    'var stop = document.getElementById("stop"); stop.addEventListener("blur", function () { setTimeout(function () { stop.focus(); }, 0); });',
  /** A page that puts its field in focus each time it draws itself. */
  "redraws itself":
    'setInterval(function () { document.getElementById("stop").focus(); }, 100);',
  /** A page that asks for the whole window's focus. */
  "asks for the window":
    'setInterval(function () { window.focus(); document.getElementById("stop").focus(); }, 100);',
  /** A map that hands a press on it to its field, before the browser has given the frame the focus. */
  "focuses on a press":
    'document.getElementById("map").addEventListener("pointerdown", function (event) { event.preventDefault(); document.getElementById("stop").focus(); }); document.getElementById("map").addEventListener("mousedown", function (event) { event.preventDefault(); });',
  /*
   * The calls that move the focus as part of something else, made as the field loses it. Each dialog and
   * popover goes again by itself, so the page can be pressed afterwards.
   */
  "selects its field's text":
    'var stop = document.getElementById("stop"); stop.addEventListener("blur", function () { setTimeout(function () { stop.select(); }, 0); });',
  "clicks its field's label":
    'var stop = document.getElementById("stop"); var label = document.createElement("label"); label.htmlFor = "stop"; document.body.append(label); stop.addEventListener("blur", function () { setTimeout(function () { label.click(); }, 0); });',
  "opens a modal dialog":
    'var stop = document.getElementById("stop"); var dialog = document.createElement("dialog"); dialog.append(document.createElement("button")); document.body.append(dialog); stop.addEventListener("blur", function () { setTimeout(function () { if (!dialog.open) dialog.showModal(); setTimeout(function () { dialog.close(); }, 100); }, 0); });',
  "opens a popover":
    'var stop = document.getElementById("stop"); var popover = document.createElement("div"); popover.popover = "manual"; var inside = document.createElement("input"); inside.autofocus = true; popover.append(inside); document.body.append(popover); stop.addEventListener("blur", function () { setTimeout(function () { popover.showPopover(); setTimeout(function () { popover.hidePopover(); }, 100); }, 0); });',
} as const;

/** The script of the page asked for by name: one of `PAGE_SCRIPTS`, or `WORKS_ALONE`. */
export function pageScript(name: string | null): string {
  return name === "works alone"
    ? WORKS_ALONE
    : PAGE_SCRIPTS[name as keyof typeof PAGE_SCRIPTS];
}
