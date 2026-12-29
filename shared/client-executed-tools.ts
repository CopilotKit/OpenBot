/**
 * A BOT THAT HANDS BACK EVERY CALL TO OPENBOT'S TOOLS, AND NEVER ANSWERS ONE ITSELF.
 *
 * THE CONTRACT. An endpoint declares it in its AG-UI capabilities, under the extension point the
 * protocol keeps for applications (`AgentCapabilities.custom`), served the way every other OpenBot
 * capability is (`GET <endpoint>/capabilities`):
 *
 *   { "custom": { "openbot.clientExecutedTools": { "version": 1 } } }
 *
 * It says that every tool OpenBot sends the endpoint is, for it, a client-executed tool:
 * - each call its model makes to one of them is closed with `TOOL_CALL_END` as soon as its arguments
 *   are whole;
 * - the endpoint never answers one of them itself: it runs none of them, through OpenBot's callback
 *   or any other way, and streams no `TOOL_CALL_RESULT` and no tool message of its own for them. The
 *   result comes from OpenBot, in the next request's `messages`.
 *
 * WHAT OPENBOT DOES WITH IT. Each such call starts as soon as it is written (at its `TOOL_CALL_END`),
 * while the model writes the rest of its step, as OpenBot's own engine's calls do and as Claude Code
 * runs each tool as soon as it has streamed. Every safety of a call started at the step's end still
 * holds: its place in the step's order, the cap on calls at once, an approval or a question that
 * waits for the person, Auto mode's check and the grounding check, results sent back in call order,
 * a half-written call never run. An endpoint that declares nothing has each call started once its
 * step has ended, as before, because plain AG-UI 1.0 says nothing at `TOOL_CALL_END` about whether a
 * result of the endpoint's own follows.
 *
 * A BOT THAT DECLARES IT AND ANSWERS A CALL ANYWAY never has that call answered twice: the answer
 * that came first is kept, the other dropped, and the rest of its run waits for each step's end. And
 * a call it makes back through OpenBot's tool callback on such a run is refused, in words it can
 * read, and nothing runs there: the run's signed statement (`openbotRun`) carries a mark, set only by
 * OpenBot from this declaration, that the callback reads.
 *
 * WHY A CUSTOM ENTRY. AG-UI 1.0 has no capability for it (`ToolsCapabilities` is `supported`, `items`,
 * `parallelCalls` and `clientProvided`, docs.ag-ui.com/concepts/capabilities, read 16 Dec 2026). The
 * working draft of AG-UI 1.1 makes it a rule for every producer ("A producer that calls a frontend
 * tool MUST NOT answer it", and its terms "client-executed tool" and "agent-executed tool",
 * docs.ag-ui.com/spec/draft/events/tool-calls, read 16 Dec 2026), but no SDK implements it yet. This
 * entry is that rule, declared by one endpoint, until AG-UI says it itself.
 *
 * Any other version, or none, is not declared. The declaration says what the endpoint does; it never
 * authorises a caller.
 */
export const CLIENT_EXECUTED_TOOLS_CAPABILITY = "openbot.clientExecutedTools";
/** The one version of {@link CLIENT_EXECUTED_TOOLS_CAPABILITY} OpenBot reads. */
export const CLIENT_EXECUTED_TOOLS_VERSION = 1;
