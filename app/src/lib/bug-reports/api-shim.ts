/**
 * TEMPORARY: the bug reports operations as the generated client will give them, until the spec for
 * them lands (slice 1). Replaced by `@/lib/api/generated/bug-reports/bug-reports` and its model.
 */
import { apiRequest } from "@/lib/api/request";

export type BugReportStatus = "received" | "looked-at" | "fixed" | "closed";

export type BugReportAttachment = {
  id: string;
  name: string;
  contentType: string;
  size: number;
};

export type BugReport = {
  id: string;
  number: number;
  status: string;
  createdAt: string;
  whatHappened: string;
  expected?: string | null;
  pageUrl?: string | null;
  attachments?: BugReportAttachment[];
  reporter?: { id: string; name?: string | null; email?: string | null } | null;
};

export type BugReportCreated = {
  id: string;
  number: number;
  status: string;
  createdAt: string;
};

export type BugReportList = {
  bugReports: BugReport[];
  nextCursor: string | null;
};

export type BugReportCreate = {
  whatHappened: string;
  expected?: string;
  pageUrl?: string;
  client?: string;
  attachments?: Blob[];
};

const base = (organizationId: string) =>
  `/api/v2/organizations/${encodeURIComponent(organizationId)}/bug-reports`;

export const createBugReport = async (
  organizationId: string,
  body: BugReportCreate,
  headers: { "Idempotency-Key": string },
  options?: Parameters<typeof apiRequest>[1],
): Promise<BugReportCreated> => {
  const formData = new FormData();
  formData.append("whatHappened", body.whatHappened);
  if (body.expected !== undefined) formData.append("expected", body.expected);
  if (body.pageUrl !== undefined) formData.append("pageUrl", body.pageUrl);
  if (body.client !== undefined) formData.append("client", body.client);
  for (const file of body.attachments ?? [])
    formData.append("attachments", file);
  return apiRequest<BugReportCreated>(base(organizationId), {
    ...options,
    method: "POST",
    headers,
    body: formData,
  });
};

export const listBugReports = async (
  organizationId: string,
  params?: { scope?: "mine" | "organization"; cursor?: string; limit?: number },
  options?: Parameters<typeof apiRequest>[1],
): Promise<BugReportList> => {
  const query = new URLSearchParams();
  if (params?.scope) query.set("scope", params.scope);
  if (params?.cursor) query.set("cursor", params.cursor);
  if (params?.limit) query.set("limit", String(params.limit));
  const suffix = query.size ? `?${query}` : "";
  return apiRequest<BugReportList>(`${base(organizationId)}${suffix}`, {
    ...options,
    method: "GET",
  });
};

export const getBugReport = async (
  organizationId: string,
  reportId: string,
  options?: Parameters<typeof apiRequest>[1],
): Promise<{ bugReport: BugReport }> =>
  apiRequest<{ bugReport: BugReport }>(
    `${base(organizationId)}/${encodeURIComponent(reportId)}`,
    { ...options, method: "GET" },
  );
