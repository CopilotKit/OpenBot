# Public-web research

OpenBot ships three public-web research providers in the plugin catalogue: **Parallel**, **Exa** and **Firecrawl**. Each one gives a Bot a search tool, which finds sources for a query, and a fetch tool, which reads pages by URL. A Bot holding both tools from one provider is told how to research with them. None of this uses the Bot's browser. Every edition turns on the three free entries (Parallel Search, Exa Search and Firecrawl) once, the first time it starts in an organization, and every Bot gets their tools, Bots made later included. An organization whose admin locked its connectors down gets none of them (see [Personal edition](personal-edition.md#web-search-is-on-from-the-start)).

| Catalogue entry           | Search tool        | Fetch tool         | Credential                                           |
| ------------------------- | ------------------ | ------------------ | ---------------------------------------------------- |
| Parallel Search           | `web_search`       | `web_fetch`        | None; provider-managed limits for light use          |
| Parallel Search (API key) | `web_search`       | `web_fetch`        | Deployment API key, sent as a Bearer token           |
| Exa Search                | `web_search_exa`   | `web_fetch_exa`    | None; free, rate-limited                             |
| Exa Search (API key)      | `web_search_exa`   | `web_fetch_exa`    | Deployment API key, sent in Exa's `x-api-key` header |
| Firecrawl                 | `firecrawl_search` | `firecrawl_scrape` | None; free access offers search, scrape and parse    |
| Firecrawl (API key)       | `firecrawl_search` | `firecrawl_scrape` | Deployment API key, sent as a Bearer token           |

## Reading a page by its address

Every Bot, built-in or connected, can also read a web page by its address without any research connector and without its browser. Give it an address ("read https://example.com/pricing", "what does this page say?") and it reads the page's text, so the answer comes back in seconds. In the conversation the step reads "Read a web page" with the page's title and its site beside it ("Download Python | Python.org · python.org"), and opens to the page it read. While the page is being read, and for a page with no title (a file or a diff), it names the site.

- **Long pages** are read in parts. The Bot reads on when it needs more.
- **A page that fails** (it doesn't exist, the site refuses readers, or it's busy) tells the Bot why and what to try next, so it moves on rather than trying the same address again.
- **When the Bot uses its browser instead:** to click through a site, fill in a form or sign in, when a page only draws its text with scripts, or when you ask to watch it open the page.
- **What it can't read:** pages behind a sign-in, and addresses on a private network. It sends no cookies or saved sign-ins.
- **Controls:** the same rules as the Bot's browser. An address your Bot found in an email or a page, rather than one you gave it, asks you first. An organization's network policy and its **Cloud network access** permission apply, and each read is in the audit log.

## Enable research

1. Nothing to add: the free entries are on from the first start. In the team edition an administrator sees each one in Admin → Connectors and can turn it off there; one turned off stays off.
2. Every Bot holds their search and fetch tools. The fintech package's **Research Desk** is written for research; it ships in `examples/fintech/catalog/` and is loaded only once its file is copied into `examples/fintech/agents/`.
3. Ask the Bot to research a topic. It searches, reads selected sources and cites their URLs. Run `/research-public-web` to select the example skill explicitly if your deployment has many tools.

For production or higher limits, set `PARALLEL_API_KEY` in the server's environment (Helm fills it from the Secret key `parallel-api-key`). The free Parallel entry is then reached with that key, sent as a Bearer token, in every organization, and every Bot is told to use Parallel first. The key is never stored or shown. The keyed entries are no longer offered in Connectors: one already added stays listed and keeps using its own key, and if a Bot holds a vendor's free and keyed entries, it is told about the keyed one.

## Skills declare roles, not providers

A skill names the research tools it needs as `@research/search` and `@research/fetch`, instead of one provider's tool names. Each role matches that role's tool on every research provider in the catalogue, intersected as always with what the Bot was granted. The shipped `research-public-web` skill does this, so it works with whichever provider a deployment connects. A role declaration grants nothing.

## Choice and controls

In a conversation, research calls are labelled for what they did, "Search the web" and "Read web pages", whichever provider made them, and the Bot does not name the provider unless asked. A read of one page names that page by its title and site, as the Bot's own page read does. Which provider a Bot holds is shown on its access page, except in the personal edition, where the free entries run in the background and are kept out of every list.

A Bot holding more than one provider is told about each and uses the one the person asks for; otherwise it picks one (Parallel, where the server has `PARALLEL_API_KEY`) and keeps to it for the conversation. Administrators can revoke tools, remove a connector or grant another provider. Every call goes through `PluginStore.callTool`, with the usual grants, action policies and audit records; no raw MCP server is added to the agent configuration.

Exa and Firecrawl name the tools that only read (`readTools` in the catalogue), and every other tool they advertise counts as a write. Firecrawl publishes tool families such as `firecrawl_monitor_*`, and Exa's agent tools spend credits, so neither can be safely described by a list of writes alone.

The provider receives model-selected objectives, search queries, requested public URLs and, for Parallel, a conversation session identifier. That is the case from the first start: the search queries and the page URLs a Bot asks for go to whichever free provider it uses. These can contain information from the person's request, so the Bot is told not to send private context public research does not need. Full conversations are not forwarded. When a provider is at a usage limit or not answering, the failed call's answer names the other providers the Bot holds, and the Bot moves to one of them unless the person asked for that provider by name. Any other failure is reported, not retried through another provider.

## Adding a provider

A provider is an entry in the server's plugin catalogue, plus its two tools in `RESEARCH_TOOLS` in `shared/research.ts` (`{ search, fetch, notes? }`, keyed by the entry's key). The table is shared because the app labels these tools too. A free entry's title also goes in `RESEARCH_APP_NAMES` there, the connectors a Bot holding no search may offer the person. Add `readTools` to the entry when its write tools cannot be listed exhaustively. A vendor that reads its key from its own header names it in `auth: { kind: "deployment-bearer", header }`. The Bot guidance, the skill roles and the transcript labels pick the new entry up with no other change.

Provider documentation: [Parallel](https://docs.parallel.ai/integrations/mcp/search-mcp), [Exa](https://exa.ai/docs/reference/exa-mcp), [Firecrawl](https://docs.firecrawl.dev/mcp-server).
