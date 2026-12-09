import {
  type MCPAppsActivityContent,
  MCPAppsActivityContentSchema,
  MCPAppsActivityType,
} from "@copilotkit/mcp-apps-renderer/activity";
import type { ReactActivityMessageRenderer } from "@copilotkit/react-core/v2";
import { McpAppCard } from "@/components/channels/mcp-app-card";

/**
 * OpenBot's own renderers for activities, passed to CopilotKit's provider once, as a module-level
 * array (the provider asks for a stable one).
 *
 * An `mcp-apps` activity is an MCP Apps widget: an app's action declared one, and the server
 * streamed it after the action's answer (or a stock AG-UI agent behind CopilotKit's MCP Apps
 * middleware did). CopilotKit draws one with a renderer of its own, which is unstyled and sends
 * its requests through a run nothing in OpenBot answers. The provider puts the renderers it is
 * given before its own built-in ones, and the transcript draws an activity with the first renderer
 * for its type, so this one draws every MCP Apps widget, in OpenBot's card (`McpAppCard`).
 *
 * Only the content schema and the type come from `@copilotkit/mcp-apps-renderer/activity`, which
 * holds no protocol code; the card loads the rest of the package when a widget is first drawn.
 */
const mcpApps: ReactActivityMessageRenderer<MCPAppsActivityContent> = {
  activityType: MCPAppsActivityType,
  content: MCPAppsActivityContentSchema,
  render: McpAppCard,
};

// biome-ignore lint/suspicious/noExplicitAny: the provider takes renderers of every content type in one array.
type AnyActivityRenderer = ReactActivityMessageRenderer<any>;

export const ACTIVITY_RENDERERS: AnyActivityRenderer[] = [mcpApps];
