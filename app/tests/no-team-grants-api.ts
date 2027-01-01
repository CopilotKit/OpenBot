const ORGANIZATION = "/api/v2/organizations/default";

/**
 * The Response a real `fetch` returns. Read before any test registers happy-dom, as each test file
 * that needs it does at its top.
 */
const NativeResponse = globalThis.Response;

/**
 * The server's answer to what the Teams row reads, for a test that fakes `fetch` by hand and is
 * about something else on the page: an organization with no teams, and an app or a skill granted to
 * none. Undefined for any other request. In a file of its own, without the test runner, so a page
 * drawn in a real browser can load it.
 */
export function answerNoTeamGrants(
  input: RequestInfo | URL,
  init?: RequestInit,
): Response | undefined {
  if ((init?.method ?? "GET").toUpperCase() !== "GET") return undefined;
  const path = new URL(String(input), "http://openbot.invalid").pathname;
  if (path === `${ORGANIZATION}/teams`)
    return NativeResponse.json({
      teams: [],
      canCreate: true,
      nextCursor: null,
    });
  if (
    path.startsWith(ORGANIZATION) &&
    /\/(apps|skills)\/[^/]+\/team-grants$/.test(path)
  )
    return NativeResponse.json({ teams: [] });
  return undefined;
}
