/*
 * The artifact bridge: how OpenBot and an artifact's sandboxed page talk. The page's side,
 * page-runtime.ts, installs itself when it is loaded, so only its types are exported here: it
 * belongs in the page, never in the app.
 */
export {
  type Capability,
  type CapabilityContext,
  type CapabilityMethod,
  type CapabilityRegistry,
  capabilities,
  createCapabilityRegistry,
} from "./capabilities";
export {
  type BridgeError,
  type BridgeHost,
  type BridgeHostOptions,
  createBridgeHost,
  documentTheme,
  openLinkInNewTab,
} from "./host";
export type { OpenBotPageApi, PageTheme } from "./page-runtime";
export {
  BRIDGE_PROTOCOL,
  BRIDGE_TAG,
  type CallErrorCode,
  type CallMessage,
  type ConnectMessage,
  connect,
  connectMessage,
  type HostMessage,
  LIMITS,
  type PageMessage,
  pageMessage,
  type ResultMessage,
  resultMessage,
  safeTokenValue,
  THEME_TOKENS,
  type Theme,
  type ThemeMessage,
  type ThemeToken,
  themeMessage,
} from "./protocol";
export {
  type ArtifactBridgeOptions,
  type ArtifactBridgeState,
  useArtifactBridge,
} from "./use-artifact-bridge";
