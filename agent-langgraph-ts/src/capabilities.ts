/**
 * What this engine declares at `GET /capabilities` (AG-UI `AgentCapabilities`).
 *
 * Tools that wait behind a search are not this engine's business. OpenBot plans which tools wait, and
 * where a run's model calls go through OpenBot's model gateway, each waiting tool carries OpenBot's
 * mark in its own JSON Schema, which the gateway turns into the provider's own loading
 * (`defer_loading`). This engine hands every tool's schema to its model as it was given, so it keeps
 * no list of which wait, exactly as any AG-UI agent a person connects.
 */

import {
  CLIENT_EXECUTED_TOOLS_CAPABILITY,
  CLIENT_EXECUTED_TOOLS_VERSION,
} from "../../shared/client-executed-tools.ts";

/**
 * That this engine turns its own tools off on a step its caller marks so (`openbotToolsOff`,
 * `toolsOffFor` in step-tools.ts): OpenBot then sends that step with the tool list the step before
 * had, so the provider's cache holds, where a Bot that declares nothing is sent it with no tools
 * (docs/agent-frameworks.md). Any Bot a person connects may declare the same.
 */
export const TOOLS_OFF_CAPABILITY = "openbot.toolsOff";
export const TOOLS_OFF_VERSION = 1;

/** What this engine declares at `GET /capabilities`. */
export function engineCapabilities(): { custom: Record<string, unknown> } {
  return {
    custom: {
      [TOOLS_OFF_CAPABILITY]: { version: TOOLS_OFF_VERSION },
      // That this engine hands back every call to OpenBot's tools and never answers one itself
      // (run.ts: no tool is ever run here), closing each with TOOL_CALL_END as soon as its arguments
      // are whole. OpenBot then starts each call while the model writes the rest of the step. This
      // declaration is the only way OpenBot's engine gets that early start, the same one any Bot a
      // person connects can make (shared/client-executed-tools.ts, docs/agent-frameworks.md).
      [CLIENT_EXECUTED_TOOLS_CAPABILITY]: {
        version: CLIENT_EXECUTED_TOOLS_VERSION,
      },
    },
  };
}
