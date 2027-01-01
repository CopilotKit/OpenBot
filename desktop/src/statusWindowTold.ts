import { invoke } from "@tauri-apps/api/core";

/**
 * Tells Status its Start request is settled. Container starts report their own outcome through
 * `status_changed`, so this covers a declined request or an earlier failure. Native starts use
 * an explicit completion event that Status can receive before the Start request returns.
 */
export function tellStatusWindowStartIsOver(native?: true) {
  invoke("start_from_status_ended", native ? { native } : undefined).catch(
    () => {},
  );
}
