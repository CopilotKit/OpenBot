/** Where docs/agent-frameworks.md is read, each framework's setup a section of it. */
export const AGENT_FRAMEWORKS_DOCS =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/agent-frameworks.md";

/**
 * The frameworks whose AG-UI receivers take the Bot's role and tool guidance at full strength only
 * from a caller they trust, by harness id, with the docs section that sets each one up. LangChain is
 * the Python LangGraph receiver, Mastra the Mastra one. "An agent you already run" may be either, so
 * it links both. Every other framework passes the role through as it ships, and gets no hint.
 *
 * Nothing here says what an endpoint declared: the address step can't know that. It says what such a
 * receiver needs, and where to read how to give it. Both New Bot surfaces read it.
 */
export const TRUSTED_GUIDANCE_SETUP: Record<
  string,
  readonly { name: string; href: string }[]
> = {
  langgraph: [
    { name: "LangGraph", href: `${AGENT_FRAMEWORKS_DOCS}#langgraph` },
  ],
  mastra: [{ name: "Mastra", href: `${AGENT_FRAMEWORKS_DOCS}#mastra` }],
  "byo-url": [
    { name: "LangGraph", href: `${AGENT_FRAMEWORKS_DOCS}#langgraph` },
    { name: "Mastra", href: `${AGENT_FRAMEWORKS_DOCS}#mastra` },
  ],
};

/** The sentence before the links, the same on both surfaces. */
export const TRUSTED_GUIDANCE_WORDS =
  "For the Bot to get its full role and tool guidance, your agent has to trust OpenBot. Add your agent's key below, or give the address of a listener only OpenBot can reach, with trusted ingress turned on. Set it up for";
