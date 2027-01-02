export const macBrowserRefusal =
  "Browser execution on macOS is blocked. Use bun --no-env-file scripts/local-browser/run.ts for supported tests in Docker.";

export function requireBrowserGuest(platform: string = process.platform): void {
  if (platform === "darwin") throw new Error(macBrowserRefusal);
}

export function browserTestsAsked(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const asked = env.OPENBOT_APP_BROWSER === "1";
  if (asked) requireBrowserGuest();
  return asked;
}
