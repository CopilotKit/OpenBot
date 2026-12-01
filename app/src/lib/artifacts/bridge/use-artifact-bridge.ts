import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { CapabilityRegistry } from "./capabilities";
import {
  type BridgeError,
  type BridgeHost,
  type BridgeHostOptions,
  createBridgeHost,
  documentTheme,
  openLinkInNewTab,
} from "./host";

export type ArtifactBridgeOptions = Omit<
  BridgeHostOptions,
  "iframe" | "onError" | "onResize" | "registry"
> & {
  registry?: CapabilityRegistry;
  onError?: (error: BridgeError) => void;
  onResize?: (height: number) => void;
};

export type ArtifactBridgeState = {
  /** The page's runtime answered the handshake. */
  ready: boolean;
  /** How tall the page says its content is, or null before it has said. */
  height: number | null;
  /** The newest error from the page, or its leaving itself. Null once the frame is new again. */
  error: BridgeError | null;
  /** Send OpenBot's theme to the page again now. */
  pushTheme: () => void;
  /** Tell the page something a capability heard, for whoever listens there with `openbot.on`. */
  emit: (capability: string, event: string, data: unknown) => void;
};

/**
 * The bridge to the artifact page in `iframeRef`, for as long as the component that draws the
 * frame is mounted. Made in a layout effect, before the frame can have loaded: render the frame
 * with its address in the same commit, and give it a new `key` (a new frame, so a new bridge)
 * whenever the address changes, such as for another version.
 *
 * The callbacks are read when they are called, so passing new ones each render is fine. A new
 * artifact, version or registry makes a new bridge.
 */
export function useArtifactBridge(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  options: ArtifactBridgeOptions,
): ArtifactBridgeState {
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [error, setError] = useState<BridgeError | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const host = useRef<BridgeHost | null>(null);
  const { artifactId, version, registry } = options;

  useLayoutEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    setReady(false);
    setHeight(null);
    setError(null);
    const created = createBridgeHost({
      iframe,
      artifactId,
      version,
      ...(registry ? { registry } : {}),
      onReady: () => {
        setReady(true);
        latest.current.onReady?.();
      },
      onResize: (next) => {
        setHeight(next);
        latest.current.onResize?.(next);
      },
      onError: (next) => {
        setError(next);
        latest.current.onError?.(next);
      },
      onOpenLink: (url) => (latest.current.onOpenLink ?? openLinkInNewTab)(url),
      getTheme: () => (latest.current.getTheme ?? documentTheme)(),
    });
    host.current = created;
    return () => {
      created.destroy();
      if (host.current === created) host.current = null;
    };
  }, [iframeRef, artifactId, version, registry]);

  return {
    ready,
    height,
    error,
    pushTheme: () => host.current?.pushTheme(),
    emit: (capability, event, data) =>
      host.current?.emit(capability, event, data),
  };
}
