/**
 * The script OpenBot Desktop's window runs on every page, word for word: tauri-plugin-opener's
 * `src/init-iife.js` at the version desktop/src-tauri/Cargo.lock pins (2.5.5). Since 1.2.12 (#2922)
 * the window may open links through it, so a plain click on a new-tab link, or a ctrl or shift
 * click on any link, that nothing before it cancelled is sent to the system browser by
 * `plugin:opener|open_url`, a loopback address included.
 *
 * Desktop releases up to 1.2.18 run it on every page, and OpenBot's page still meets them, so a
 * test runs it too. Newer shells build the plugin without it (`opener_without_link_script`), and
 * windowPageScripts.ts includes it only while main.rs does.
 *
 * Kept here so a test runs the window's own rule, not a likeness of it.
 * app/tests/artifact-links-open-in-app.test.tsx fails when Cargo.lock moves to another version, so
 * this is read again from the new one.
 */
export const TAURI_OPENER_VERSION = "2.5.5";

export const TAURI_OPENER_INIT_SCRIPT = `!function(){"use strict";"function"==typeof SuppressedError&&SuppressedError,window.addEventListener("click",function(e){if(e.defaultPrevented||0!==e.button||e.metaKey||e.altKey)return;const t=e.composedPath().find(e=>e instanceof Node&&"A"===e.nodeName.toUpperCase());if(!t||!t.href||"_blank"!==t.target&&!e.ctrlKey&&!e.shiftKey)return;const n=new URL(t.href);["http:","https:","mailto:","tel:"].every(e=>n.protocol!==e)||(e.preventDefault(),async function(e,t={},n){window.__TAURI_INTERNALS__.invoke(e,t,n)}("plugin:opener|open_url",{url:n}))})}();`;
