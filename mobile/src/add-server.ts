/**
 * Adding an MCP server by its address from the phone: what the form checks before the press, as the web app's form
 * does (app/src/lib/plugins/form.ts). The server decides the rest (whether it needs a key, whether the address is safe
 * to reach) and says so. Imports nothing that needs a phone.
 */

/** An HTTP header's name: the characters a header name may hold, and nothing else. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** An address as a URL, or null where it isn't one. */
function parse(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

export type ServerForm = {
  title: string;
  url: string;
  token: string;
  tokenHeader: string;
};

/** What is wrong with each box, in the web app's words. Empty when the form can be sent. */
export function serverFormProblems(
  form: ServerForm,
): Partial<Record<keyof ServerForm, string>> {
  const problems: Partial<Record<keyof ServerForm, string>> = {};
  const title = form.title.trim();
  if (!title) problems.title = "Give it a name.";
  else if (title.length > 60)
    problems.title = "Keep the name under 60 characters.";
  const url = form.url.trim();
  const parsed = parse(url);
  if (!url) problems.url = "Enter the server's address.";
  else if (!parsed)
    problems.url = "Enter the full address, starting with https://.";
  else if (!/^https?:$/.test(parsed.protocol))
    problems.url = "Enter a web address that starts with https://.";
  const header = form.tokenHeader.trim();
  // Read only with a key, so a name left behind after the key was cleared never holds the form up.
  if (form.token.trim() && header) {
    if (header.length > 100)
      problems.tokenHeader = "Keep the header name under 100 characters.";
    else if (!HEADER_NAME.test(header))
      problems.tokenHeader =
        "A header name is letters, numbers and hyphens, such as x-api-key.";
  }
  return problems;
}

/**
 * createApp's body for the form: every box trimmed, the key and its header only when given, and
 * always just for the person adding it. The phone offers no choice of who it's for, and a visibility
 * left out is everyone for an admin (createApp keeps that for older apps), so it is always said, as
 * the web app's form says it by default. The personal edition's one person is everyone whatever is
 * sent.
 */
export function serverBody(form: ServerForm) {
  const token = form.token.trim();
  const tokenHeader = form.tokenHeader.trim();
  return {
    from: "address" as const,
    title: form.title.trim(),
    url: form.url.trim(),
    ...(token ? { token } : {}),
    ...(token && tokenHeader ? { tokenHeader } : {}),
    visibility: "private" as const,
  };
}

/** What a refusal of the server says to somebody, by the server's code, where the web app says it its own way. */
export function serverRefusal(
  code: string | undefined,
  message: string,
  mayGiveKey: boolean,
): string {
  if (code === "APP_NEEDS_KEY" && !mayGiveKey)
    return "This server needs a key, and only an admin can add one. Ask an admin to add it.";
  return message;
}
