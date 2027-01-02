import { presetProviderOfHost } from "@openbot/shared/ai-providers";
import { connectionName } from "@/lib/ai-connection/describe";
import { AI_PROVIDERS } from "@/lib/ai-connection/providers";
import type { AiConnectionLogin } from "@/lib/api/generated/model";
import type { DesktopAiConnection } from "./queries";

/** One line of the AI model dialog: what it is, and this installation's answer. */
export type AiConnectionDetail = { label: string; value: string };

/** The AI connection in a person's words: who provides it, how OpenBot signs in, and the model. */
export type AiConnectionSummary = {
  /** The provider's name, for the Provider line. */
  provider: string;
  /** The connection's name, as every other screen titles it (connectionName). */
  name: string;
  /** The row's second line: how OpenBot signs in, and the model when one was named. */
  summary: string;
  details: AiConnectionDetail[];
};

/**
 * The provider whose own address the setup window filled in (shared/ai-providers.ts), by host, in
 * the row's words. Any other address is the person's own.
 */
function presetName(host: string | null): string | undefined {
  const id = presetProviderOfHost(host);
  return id
    ? (AI_PROVIDERS.find((row) => row.id === id)?.name ?? id)
    : undefined;
}

function signedIn(
  kind: NonNullable<DesktopAiConnection["kind"]>,
  host: string | null,
): { provider: string; signIn: string; said: string } {
  switch (kind) {
    case "claude-plan":
      return {
        provider: "Anthropic",
        signIn: "Claude plan",
        said: "Signed in with your Claude plan.",
      };
    case "chat-gpt-plan":
      return {
        provider: "OpenAI",
        signIn: "ChatGPT plan",
        said: "Signed in with your ChatGPT plan.",
      };
    case "anthropic-api-key":
      return {
        provider: "Anthropic",
        signIn: "API key",
        said: "Uses your Anthropic API key.",
      };
    case "open-ai-api-key":
      return {
        provider: "OpenAI",
        signIn: "API key",
        said: "Uses your OpenAI API key.",
      };
    case "google-oauth":
      return {
        provider: "Google Gemini",
        signIn: "Google account",
        said: "Signed in with your Google account.",
      };
    case "xai-oauth":
      return {
        provider: "Grok",
        signIn: "Grok account",
        said: "Signed in with your Grok account.",
      };
    case "cloudflare-oauth":
      return {
        provider: "Cloudflare",
        signIn: "Cloudflare account",
        said: "Signed in with your Cloudflare account.",
      };
    case "compatible-endpoint": {
      const preset = presetName(host);
      if (preset)
        return {
          provider: preset,
          signIn: "API key",
          said: `Uses your ${preset} API key.`,
        };
      return {
        provider: "OpenAI-compatible",
        signIn: host ?? "Your own address",
        said: host ? `Connected to ${host}.` : "Connected to your own address.",
      };
    }
  }
}

/** OpenBot Desktop's kind of connection, as the server's provider and way in. */
function wayIn(
  kind: NonNullable<DesktopAiConnection["kind"]>,
  host: string | null,
): { provider: string; login: AiConnectionLogin } {
  switch (kind) {
    case "claude-plan":
      return { provider: "anthropic", login: "plan" };
    case "chat-gpt-plan":
      return { provider: "openai", login: "plan" };
    case "anthropic-api-key":
      return { provider: "anthropic", login: "api-key" };
    case "open-ai-api-key":
      return { provider: "openai", login: "api-key" };
    case "google-oauth":
      return { provider: "google", login: "oauth" };
    case "xai-oauth":
      return { provider: "xai", login: "oauth" };
    case "cloudflare-oauth":
      return { provider: "cloudflare", login: "oauth" };
    case "compatible-endpoint":
      return {
        provider: presetProviderOfHost(host) ?? "openai-compatible",
        login: "endpoint",
      };
  }
}

/** What Settings says about the AI connection; null when none has been chosen yet. */
export function describeAiConnection(
  connection: DesktopAiConnection,
): AiConnectionSummary | null {
  if (!connection.kind) return null;
  const { provider, signIn, said } = signedIn(
    connection.kind,
    connection.endpointHost,
  );
  const details: AiConnectionDetail[] = [
    { label: "Provider", value: provider },
    {
      label:
        connection.kind === "compatible-endpoint" && signIn !== "API key"
          ? "Address"
          : "Sign-in",
      value: signIn,
    },
  ];
  if (connection.model)
    details.push({ label: "Model", value: connection.model });
  return {
    provider,
    name: connectionName({
      ...wayIn(connection.kind, connection.endpointHost),
      endpointHost: connection.endpointHost,
    }),
    summary: connection.model ? `${said} Model: ${connection.model}` : said,
    details,
  };
}
