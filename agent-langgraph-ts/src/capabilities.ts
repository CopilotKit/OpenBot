/**
 * What this engine declares at `GET /capabilities` (AG-UI `AgentCapabilities`).
 *
 * Tools that wait behind a search are not this engine's business. OpenBot plans which tools wait, and
 * where a run's model calls go through OpenBot's model gateway, each waiting tool carries OpenBot's
 * mark in its own JSON Schema, which the gateway turns into the provider's own loading
 * (`defer_loading`). This engine hands every tool's schema to its model as it was given, so it keeps
 * no list of which wait, exactly as any AG-UI agent a person connects.
 */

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
    },
  };
}
