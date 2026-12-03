/**
 * A WebSocket's address, same-origin unless a Vite runtime says otherwise.
 *
 * In production the server serves the app and answers the `/api` WebSocket upgrade on the same
 * origin, so the browser's own host is the target — including behind an ingress that terminates TLS
 * on 443 and never exposes the container's port. Deriving the socket from `window.location` is the
 * standard shape for a reverse-proxied deployment, and it is the default here because it is the case
 * that must not break.
 *
 * Development and the desktop's `vite preview` are the exception. There Vite serves the app on
 * APP_PORT and proxies `/api` to the server on SERVER_PORT, a different origin, and under bun that
 * proxy cannot carry a WebSocket at all (oven-sh/bun#24127): the upgrade is answered with a plain
 * HTTP response and the socket never opens. So those two runtimes address the server directly, by
 * the port each announces on `window.__OPENBOT_WS_PORT__`. Nothing announces it in the built bundle
 * the server hands out, so a production page has no port to override with and stays same-origin.
 *
 * Embedded in a host page, the page's origin is the host's, not the server's. The socket then opens
 * at the configured API host, with the scheme following the API's (wss for https), and neither the
 * announced port nor `window.location` is consulted.
 */
import { organizationId } from "@/lib/api/request";
import { embedConfig } from "@/lib/embed/config";

declare global {
  interface Window {
    __OPENBOT_WS_PORT__?: string;
  }
}

function announcedPort(): string {
  return typeof window !== "undefined" &&
    typeof window.__OPENBOT_WS_PORT__ === "string"
    ? window.__OPENBOT_WS_PORT__
    : "";
}

function validPort(port: string): string {
  // A whitespace, alphabetic, or out-of-range value used to be interpolated into the authority,
  // so `new WebSocket()` threw synchronously inside the effects that open it. Only whole digits
  // in range override same-origin.
  if (!/^\d+$/.test(port.trim())) return "";
  const n = Number(port.trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) return "";
  return String(n);
}

/**
 * The path of one of the API's sockets, under the organization's address as every REST resource is:
 * `/conversation-events`, `/computers/{botId}/screen`, `/computers/{botId}/terminal`. They are
 * described in api/asyncapi.yaml, as the REST operations are in api/openapi.yaml.
 */
export function apiSocketPath(rest: string): string {
  return `/api/v2/organizations/${organizationId()}${rest}`;
}

export function socketUrl(
  path: string,
  location: {
    protocol: string;
    hostname: string;
    host: string;
  } = window.location,
  port: string = announcedPort(),
): string {
  const embed = embedConfig();
  if (embed) {
    const api = new URL(embed.apiBaseUrl);
    return `${api.protocol === "https:" ? "wss:" : "ws:"}//${api.host}${path}`;
  }
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  // A port only when a Vite runtime named one: the app is not same-origin with the server there.
  // Otherwise the browser's own host, which is the server's own origin in production.
  const usable = validPort(port);
  const authority = usable ? `${location.hostname}:${usable}` : location.host;
  return `${scheme}//${authority}${path}`;
}
