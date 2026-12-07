import { invoke } from "@tauri-apps/api/core";

/**
 * Tells the Status window that a Start it asked for is over without one: this window had
 * something to ask first (`startOnOffer`), or its Start stopped before OpenBot's own start, which
 * says so itself (`status_changed`). The Status window says Starting OpenBot… from its press until
 * it reads again, and would otherwise say it until it was closed (`start_from_status_ended`).
 */
export function tellStatusWindowStartIsOver() {
  invoke("start_from_status_ended").catch(() => {});
}
