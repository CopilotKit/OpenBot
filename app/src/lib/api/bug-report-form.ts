import type { CreateBugReportRequest } from "./generated/model";

/**
 * The multipart body of createBugReport, for the generated client (app/orval.config.ts).
 *
 * `client` goes as a text field holding its JSON, which is what the server reads: a part that is a
 * file (orval's default for a JSON-encoded part since 8.53) would be read as no client at all, and the
 * report would lose the app's version, platform and recent failed requests.
 */
export const bugReportForm = (body: CreateBugReportRequest): FormData => {
  const form = new FormData();
  form.append("whatHappened", body.whatHappened);
  if (body.expected !== undefined) form.append("expected", body.expected);
  if (body.pageUrl !== undefined) form.append("pageUrl", body.pageUrl);
  if (body.client !== undefined)
    form.append("client", JSON.stringify(body.client));
  for (const file of body.attachments ?? []) form.append("attachments", file);
  return form;
};
