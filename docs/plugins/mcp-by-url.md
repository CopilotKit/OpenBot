# MCP servers added by URL

Any remote MCP server OpenBot doesn't list (Figma's, Fireflies', your own) can be added by its
address from **Plugins → Connectors → Add connector → Add custom MCP connector**, or by an admin from **Admin → Connectors → Add custom MCP
connector**, and given to Bots like any other connector. A Bot can do the same when asked ("add a custom MCP
server at https://example.com/mcp"): its `add_custom_mcp` tool runs the same checks, and the person
approves it on a card first.

In the team edition anybody may add one while the organization's connectors are open, and only an admin
once an admin has locked them down.

## Who it's for

In the team edition, **Add custom MCP connector** asks who the server is for:

- **Just me** (the default): only you and your Bots can use it. Nobody else sees it under Connectors,
  admins included.
- **Everyone in** your organization: everyone can connect it, and Bots can be given its tools.

Only an admin is offered **Everyone**. A member isn't offered the choice: the form says the server is
added just for them. This is how Claude, ChatGPT, Cursor and Gemini Enterprise work too: anybody can
add a custom connector for themselves, and only an admin publishes one to the whole organization. The
personal edition has one person, so it asks nothing.

The **Add custom MCP connector** button waits until the form knows who you are and what it can offer,
so it can't add the server for more people than you chose. In OpenBot Mobile the form offers no
choice: it adds the server just for you, and an admin can make it everyone's from its page in the
web app. **Reconnect**, for an app you used in another assistant on your own, adds it just for you
too.

The server's page has a **Who it's for** row, and the right people can change it there:

- **Everyone → Just me**: the person who added it can, and so can any admin. While the organization's
  connectors are locked down, only an admin can. It asks first, because everyone else loses it: their
  connections to it end, and it's taken from every Bot you don't own, an admin's included. You and
  your Bots keep it. The question says how many Bots lose it, such as "3 Bots lose access to
  connectors made just yours: RevOps data (3).", and **Make it just mine** waits until the count is
  there. Making it everyone's again later doesn't give it back to their Bots.
- **Just me → Everyone**: only an admin.

Changing who it's for never deletes the server.

## Deleting it

A server added by its address has a **Delete** button on its page, in both editions. It asks first,
and the question says who loses it: just you and your Bots for a server that is just yours, or
everyone in the organization for one that is everyone's. A server that is just yours is yours to
delete, whether connectors are open or locked down. One that is everyone's can be deleted by an admin, or,
while connectors are open, by the member who added it. A deleted server isn't kept anywhere, so to use it
again, add it again with **Add custom MCP connector**. Connectors from the catalogue and the directory keep their
on and off switch, because turning one back on brings it back.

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

Every server added by its address is under **Connectors → Your connectors** for everyone it is for (just you, or
everyone in the organization), whatever state it is in, and never under **Browse connectors** (which is the
directory, where there is one). Its line is its host. One that signs each person in reads **Not
connected** with **Connect** until you sign in, then **Connected**; one press of its tile opens its
page with the sign-in started. One with no account reads **On**. One that couldn't be reached reads
**Needs attention** with **Try again**. Its page has no on and off switch: it has **Who it's for**
and **Delete** (above). This is how Claude lists a custom connector: in your own list straight away,
with Connect until you sign in
([Claude: getting started with connectors](https://claude.com/docs/connectors/getting-started)).

In the team edition, where the deployment is embedded with host tokens turned on, an admin can also
fill in **Token endpoint** on the form so the server is reached as the person asking with a token
the host app issues. See [Embedded sign-in](../configuration.md#embedded-sign-in).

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
expire, then refreshed. A server that stops honouring the refresh token, or turns a sign-in down,
asks the person to reconnect: the Bot's card offers **Reconnect**, and once the person has signed in
again the card says the connector is ready and the conversation carries on by itself, with no need to ask
again.

## When its tools change

A server that adds or removes tools, and says so (it declares `tools.listChanged` and sends
`notifications/tools/list_changed`, as the [MCP
specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#list-changed-notification)
asks), is listed again by itself, as **Refresh tools** would list it, as soon as it says so while a
Bot is using it. Its new tools then show on its page and can be given to Bots like any other; a Bot's
grants on the tools it already had stay as they were. Claude Code does the same since 2.1.0. A server
that changes its tools without saying so keeps its old list until somebody presses **Refresh tools**
on its page.

Registration happens when the server is added, so a server that only accepts clients it has approved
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

With **Admin → Connectors → Approved connectors → Only approved connectors** on, a server can only be added by its
address once an admin has approved that address there (**Approve a connector by its address**). An
admin adding one is offered **Approve and add** on the form. A server added at an approved address is
approved by the same entry, so its calls go through. The personal edition has no allowlist.

Turning the allowlist on approves every connector already added, so nothing in use is cut off; the admin
then turns off the ones they don't want. While it is on, a connector an admin adds, connects or gives a
Bot (from the directory, the chat card, or by approving a request) is approved in the same press. A
member's request approves nothing until an admin approves it. With it off, each connector's switch reads on
and can't be changed, because every connector can be used. Routines and OpenBot settings are always on and
are never held back.
