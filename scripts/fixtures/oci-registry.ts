#!/usr/bin/env bun
/**
 * A stand-in for ghcr.io's registry API, for the code that reads whether a release's images are
 * published (scripts/release-images.ts). It answers the way ghcr.io answered on 11 December 2026:
 *
 * - `GET /v2/<repository>/manifests/<tag or digest>` with no token: 401 and
 *   `WWW-Authenticate: Bearer realm="<this>/token",service="ghcr.io",scope="repository:<repository>:pull"`;
 * - `GET /token?service=…&scope=…`: `{"token": "…"}`, anonymous, for a public repository;
 * - with the token: the manifest, with its media type as `Content-Type` and its digest as
 *   `Docker-Content-Digest`, or 404 `{"errors":[{"code":"MANIFEST_UNKNOWN",…}]}` when it is not there.
 *
 * What it holds is a JSON file (REGISTRY_STATE) read on every request, so a test publishes an image
 * by writing it: `{"manifests": {"copilotkit/openbot": {"v1.2.18": {…}}}, "unavailable": 0}`.
 * `unavailable` answers that many requests 503 first, as a registry failing for a moment. Every
 * request is appended to REGISTRY_LOG. Prints its port on stdout once it listens, on loopback only.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

type State = {
  manifests: Record<string, Record<string, unknown>>;
  unavailable?: number;
};

const statePath = process.env.REGISTRY_STATE ?? "";
const log = process.env.REGISTRY_LOG ?? "";
const read = () => JSON.parse(readFileSync(statePath, "utf8")) as State;

const digestOf = (text: string) =>
  `sha256:${new Bun.CryptoHasher("sha256").update(text).digest("hex")}`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    const auth = request.headers.get("authorization") ?? "";
    if (log)
      appendFileSync(
        log,
        `${JSON.stringify({ path: url.pathname + url.search, auth: auth.startsWith("Bearer ") })}\n`,
      );
    const state = read();
    if ((state.unavailable ?? 0) > 0) {
      state.unavailable = (state.unavailable ?? 0) - 1;
      writeFileSync(statePath, JSON.stringify(state));
      return new Response("upstream unavailable", { status: 503 });
    }
    if (url.pathname === "/token") {
      const scope = url.searchParams.get("scope") ?? "";
      if (url.searchParams.get("service") !== "ghcr.io" || !scope)
        return Response.json({ errors: [{ code: "DENIED" }] }, { status: 401 });
      return Response.json({ token: `anonymous:${scope}` });
    }
    const match = /^\/v2\/(.+)\/manifests\/([^/]+)$/.exec(url.pathname);
    if (!match) return new Response("not found", { status: 404 });
    const [, repository, reference] = match as unknown as [
      string,
      string,
      string,
    ];
    if (auth !== `Bearer anonymous:repository:${repository}:pull`)
      return Response.json(
        {
          errors: [
            { code: "UNAUTHORIZED", message: "authentication required" },
          ],
        },
        {
          status: 401,
          headers: {
            "www-authenticate": `Bearer realm="${url.origin}/token",service="ghcr.io",scope="repository:${repository}:pull"`,
          },
        },
      );
    const byTag = state.manifests[repository] ?? {};
    let body = byTag[reference];
    if (!body && reference.startsWith("sha256:"))
      body = Object.values(byTag).find(
        (manifest) => digestOf(JSON.stringify(manifest)) === reference,
      );
    if (!body)
      return Response.json(
        { errors: [{ code: "MANIFEST_UNKNOWN", message: "manifest unknown" }] },
        { status: 404 },
      );
    const text = JSON.stringify(body);
    return new Response(text, {
      headers: {
        "content-type": String(
          (body as { mediaType?: string }).mediaType ??
            "application/vnd.oci.image.manifest.v1+json",
        ),
        "docker-content-digest": digestOf(text),
      },
    });
  },
});

console.log(server.port);
