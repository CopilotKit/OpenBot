# MCP servers added by URL

Any remote MCP server OpenBot doesn't list (Figma's, Fireflies', your own) can be added by its
address from **Connections → Add custom MCP**, or by an admin from **Admin → Apps → Add custom
MCP**, and given to Bots like any other app. A Bot can do the same when asked ("add a custom MCP
server at https://example.com/mcp"): its `add_custom_mcp` tool runs the same checks, and the person
approves it on a card first.

A server is added for everyone in the organization. In the team edition anybody may add one while
the organization's apps are open, and only an admin once an admin has locked them down.

OpenBot asks the server, with no credential, how it is reached:

| The server answers | OpenBot does |
| --- | --- |
| A normal MCP reply | Adds it and lists its tools at once. Bots use it as it is. |
| `401` or `403` with an OAuth challenge (the [MCP authorization spec](https://modelcontextprotocol.io/specification/latest/basic/authorization)) | Discovers its authorization server (RFC 9728 protected resource metadata, then RFC 8414 or OpenID discovery), introduces itself there (below), and sends the person to its sign-in page. Each person signs in with their own account; every call runs on their token. |
| `401` or `403` with no sign-in to follow | Asks for a key. The key is the server's own, used by every Bot that uses it, so in the team edition only an admin may give one. It is sent as `Authorization: Bearer` unless **Key header** names the server's own header, such as `x-api-key`. |

| An error in place of its tools (a tunnel whose server isn't running yet, a server that's down) | Adds it anyway, with the reason. It reads **Needs attention** until it lists its tools; **Try again** asks it again. A server that can't be reached at all is refused on the form: check the address. |

Where only the server's host is given (`https://mcp.example.com`) and the server's metadata names
its MCP address on that host (`https://mcp.example.com/mcp`), that address is added instead.

## Where it shows up

Every server added by its address is under **Apps → Your apps**, for everyone in the organization,
whatever state it is in, and never under **Browse apps** (which is the directory, where there is
one). Its line is its host. One that signs each person in reads **Not connected** with **Connect**
until you sign in, then **Connected**; one press of its tile opens its page with the sign-in
started. One with no account reads **On**. One that couldn't be reached reads **Needs attention**
with **Try again**. Its page keeps the switch that removes it: turning that off asks first
(**Remove it** or **Cancel**), because a server added by its address isn't kept anywhere once it is
removed, so it can't be switched back on, only added again. This is how Claude lists a custom
connector: in your own list straight away, with Connect until you sign in
([Claude: getting started with connectors](https://claude.com/docs/connectors/getting-started)).

In the team edition, where the deployment is embedded with host tokens turned on, an admin can also
fill in **Token endpoint** on the form so the server is reached as the person asking with a token
the host app issues. See [Embedded sign-in](../configuration.md#embedded-sign-in).

## Widgets (MCP Apps)

A server's tool can come with a widget of its own: an interactive view, written to the
[MCP Apps spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
that the tool names in `_meta.ui.resourceUri` as a `ui://` page of type `text/html;profile=mcp-app`.
When a Bot uses such a tool, the person sees the widget in the conversation, right after the step,
in a card named by the app and the action. The Bot still reads only the tool's text answer, as
before; the widget is drawn from the whole answer (`structuredContent` and the rest), which is never
added to what the model reads. The widget is drawn again when the conversation is opened later.

A widget runs in a sandboxed frame with no access to OpenBot's page, your session or your other
apps. What it may ask for:

- **Its own server's actions.** A widget can call the tools of the server it came from, and no
  other's, including tools only a widget may call (`visibility: ["app"]`). Each call goes through
  the Bot that drew the widget, as a call of that Bot: its grant, the action rules and the audit
  trail apply, for the person looking at it. A call a rule would hold for the person's approval is
  refused for now, with a sentence saying so.
- **The network, only where it declared.** Its page is held to the policy its resource declares in
  `_meta.ui.csp` (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`). One that
  declares nothing gets the spec's default: no network, no frames, its own inline scripts and
  styles.
- **A link.** OpenBot asks the person first, naming the site, then opens it in a new tab (OpenBot
  Desktop opens it in the person's browser).
- **A message.** OpenBot puts the words in the message box for the person to read, change and send.
  It never sends one for the widget.

OpenBot passes the widget its theme, light or dark, and its colors, type and corners in the spec's
standard variables, so a widget that reads them looks like the rest of the app. Widgets are drawn
inline only.

This holds for every Bot, whichever engine runs it. An agent connected over AG-UI that runs MCP
Apps tools of its own (through CopilotKit's MCP Apps middleware) gets its widgets drawn the same
way; their requests go back to that agent.

## Signing in

The consent request uses PKCE (S256) and the `resource` parameter (RFC 8707). The callback checks the
`iss` the server sends back against the issuer it discovered (RFC 9207) before redeeming the code.
Discovery, registration, the authorization URL, the code exchange and refresh are the MCP TypeScript
SDK's own (`@modelcontextprotocol/client`, v2).

OpenBot introduces itself in one of two ways. Where the authorization server accepts client ID
metadata documents (`client_id_metadata_document_supported`), OpenBot's client id can be the
address of a document it publishes at `/api/plugins/oauth/client-metadata.json`, and nothing is
registered. Otherwise it registers (RFC 7591). Where a server offers both, OpenBot Cloud uses the
document and every other deployment registers. A deployment with no public https address (OpenBot
Desktop, a server on a private network) can't publish a document, so a server that takes only
documents can't be signed in to from there.

Each person's token set (access token, refresh token, expiry) is encrypted in the vault as an
`mcp_user_token`, like the catalogue's OAuth apps. The access token is used until it is about to
expire, then refreshed. A server that stops honouring the refresh token asks the person to reconnect.

Registration happens when the server is added, so a server that only accepts apps it has approved
says so on the form, and nothing is left behind. Figma's remote server is one: it only accepts the
clients in its own catalogue, and refuses OpenBot's registration with `403`.

In OpenBot Desktop the sign-in opens in the person's browser and hands them back to the Desktop
window afterwards, the same way the Composio and Arcade connections do.

## Safety

Every address OpenBot fetches, the server's and every endpoint its metadata names, is held to the
same floor as the server's own address: https only, no IP literals, no `localhost`, no internal
suffixes, no cloud metadata hosts, no credentials in the address, and no redirects followed. A server
whose metadata names a resource for a different address, or whose authorization server metadata names
a different issuer, is refused.

`OPENBOT_ALLOW_LOOPBACK_MCP=1` admits `http://127.0.0.1:<port>` and `[::1]` for development and the
end-to-end tests, which run a real OAuth MCP server on this machine.
Leave it unset anywhere people use OpenBot.

## The MCP allowlist (team edition)

With **Admin → Apps → Connectors → Only approved connectors** on, a server can only be added by its
address once an admin has approved that address there (**Approve a connector by its address**). An
admin adding one is offered **Approve and add** on the form. A server added at an approved address is
approved by the same entry, so its calls go through. The personal edition has no allowlist.

Turning the allowlist on approves every app already added, so nothing in use is cut off; the admin
then turns off the ones they don't want. While it is on, an app an admin adds, connects or gives a
Bot (from the directory, the chat card, or by approving a request) is approved in the same press. A
member's request approves nothing until an admin approves it. With it off, each app's switch reads on
and can't be changed, because every app can be used. Routines and OpenBot settings are always on and
are never held back.
