/**
 * The artifacts area of the API, called the way the generated client calls it.
 *
 * TEMPORARY, AND SHAPED TO BE REPLACED. Each function here has the signature Orval gives an
 * operation (organization, path parameters, parameters, headers, options) and goes through the
 * generated client's own transport (`apiRequest`), so when `api/openapi/artifacts.yaml` lands these
 * become re-exports of `@/lib/api/generated/artifacts/artifacts` and the factories in queries.ts and
 * mutations.ts keep calling them unchanged. Listed in api/client-boundary.allow.ts as temporary until
 * then.
 */
import { type ApiRequestOptions, apiRequest } from "@/lib/api/request";
import type {
  Artifact,
  ArtifactKind,
  ArtifactScope,
  ArtifactVersion,
  ArtifactVersionContent,
} from "./types";

const base = (organizationId: string) =>
  `/api/v2/organizations/${encodeURIComponent(organizationId)}/artifacts`;

const one = (organizationId: string, artifactId: string) =>
  `${base(organizationId)}/${encodeURIComponent(artifactId)}`;

export type ListArtifactsParams = {
  scope?: ArtifactScope;
  kind?: ArtifactKind;
  search?: string;
  cursor?: string;
  limit?: number;
};

export type ArtifactPage = { artifacts: Artifact[]; nextCursor: string | null };
export type ArtifactResponse = { artifact: Artifact };
export type ArtifactVersionPage = {
  versions: ArtifactVersion[];
  nextCursor: string | null;
};
export type WriteHeaders = { "Idempotency-Key": string };

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
}

export function listArtifacts(
  organizationId: string,
  params: ListArtifactsParams = {},
  options?: ApiRequestOptions,
): Promise<ArtifactPage> {
  return apiRequest(`${base(organizationId)}${query(params)}`, {
    ...options,
    method: "GET",
  });
}

export function getArtifact(
  organizationId: string,
  artifactId: string,
  options?: ApiRequestOptions,
): Promise<ArtifactResponse> {
  return apiRequest(one(organizationId, artifactId), {
    ...options,
    method: "GET",
  });
}

export function listArtifactVersions(
  organizationId: string,
  artifactId: string,
  params: { cursor?: string; limit?: number } = {},
  options?: ApiRequestOptions,
): Promise<ArtifactVersionPage> {
  return apiRequest(
    `${one(organizationId, artifactId)}/versions${query(params)}`,
    { ...options, method: "GET" },
  );
}

export function getArtifactVersion(
  organizationId: string,
  artifactId: string,
  version: number,
  options?: ApiRequestOptions,
): Promise<ArtifactVersionContent> {
  return apiRequest(`${one(organizationId, artifactId)}/versions/${version}`, {
    ...options,
    method: "GET",
  });
}

/** Copies an old version to the top: a new version, and nothing in the history is lost. */
export function restoreArtifactVersion(
  organizationId: string,
  artifactId: string,
  version: number,
  body: { ifVersion: number },
  headers: WriteHeaders,
  options?: ApiRequestOptions,
): Promise<ArtifactResponse> {
  return apiRequest(
    `${one(organizationId, artifactId)}/versions/${version}/restore`,
    {
      ...options,
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
  );
}

/** A copy of one version as a new artifact of the person's own, private to them. */
export function duplicateArtifact(
  organizationId: string,
  artifactId: string,
  body: { version: number },
  headers: WriteHeaders,
  options?: ApiRequestOptions,
): Promise<ArtifactResponse> {
  return apiRequest(`${one(organizationId, artifactId)}/duplicate`, {
    ...options,
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

export function pinArtifact(
  organizationId: string,
  artifactId: string,
  headers: WriteHeaders,
  options?: ApiRequestOptions,
): Promise<void> {
  return apiRequest(`${one(organizationId, artifactId)}/pin`, {
    ...options,
    method: "PUT",
    headers,
  });
}

export function unpinArtifact(
  organizationId: string,
  artifactId: string,
  headers: WriteHeaders,
  options?: ApiRequestOptions,
): Promise<void> {
  return apiRequest(`${one(organizationId, artifactId)}/pin`, {
    ...options,
    method: "DELETE",
    headers,
  });
}

/**
 * Where one version is downloaded as a file of a format (export slice). A plain address the browser
 * downloads with the session's cookie, as a sent file's is; the server answers with
 * `Content-Disposition: attachment`.
 */
export function artifactExportAddress(
  organizationId: string,
  artifactId: string,
  version: number,
  format: string,
): string {
  return `${one(organizationId, artifactId)}/versions/${version}/export${query({ format })}`;
}
