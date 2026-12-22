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
} as const;
