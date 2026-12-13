/**
 * Whether to offer reporting a problem: false only where the server's `deployment` says bug
 * reporting is switched off (`bugReports: false`). A report goes to CopilotKit and nowhere else, and
 * whoever runs an OpenBot may switch that off. A server older than the switch doesn't say, and is
 * offered it as before; so is a `deployment` not read yet.
 */
export function offersBugReports(
  deployment: { bugReports?: unknown } | undefined,
): boolean {
  return deployment?.bugReports !== false;
}
