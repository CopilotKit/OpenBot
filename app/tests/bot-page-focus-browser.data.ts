/** The page bot-page-focus-browser.test.tsx puts above the message box: a map to press, and a field. */
export const PAGE_MARKUP =
  '<div id="map" tabindex="0" style="height:100px;background:#9cf">Map</div><input id="stop" aria-label="Stop">';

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
