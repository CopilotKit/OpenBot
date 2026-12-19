/**
 * What a Bot is told about itself beside its role: the scope of its role, and which model and
 * framework it runs on.
 */

/**
 * What a role is to the messages a Bot receives, said once and the same way everywhere.
 *
 * This used to be said three ways: a brought Bot was told its "standing role applies in every
 * channel" and to treat channel messages "as task-specific instructions within it", a built-in Bot
 * was told the person's own instructions decide how and the role decides what, and remembered facts
 * said "current user instructions take precedence". The three agree, so the first and last are said
 * as one rule here, and the person's own instructions keep their sentence beside them.
 */
export const ROLE_SCOPE_GUIDANCE =
  "Your role applies in every conversation, and each message sets the task within it. What the person says in the conversation comes before anything remembered about them.";

/**
 * Which model the Bot is answering on, named as the composer's model picker names it.
 *
 * Asked which model and framework it ran on, a Bot on the LangGraph harness named its framework
 * (its standing role says "Powered by ...") and said it had no access to its model's name, while
 * the picker under its answer read GPT-6.1 Terra. The model is the person's pick for the
 * conversation, or the default, and can change from one message to the next, so it is said on every
 * run, beside the date, and the Bot is told to trust this line over an earlier answer.
 */
export function modelGuidance(label: string): string {
  return `The AI model you are running on is ${label}. If you are asked which model you are, that is the answer. The model can change between messages, so trust this line over anything said earlier in the conversation.`;
}

/**
 * Which agent framework the Bot runs on, by the name the app gives it ("OpenBot", "LangChain
 * (LangGraph)", "Claude Agent SDK").
 *
 * Decided by what runs the Bot, never by its subtitle: a subtitle is the person's to write, and the
 * starter asked which framework it ran on could only go by one that happened to say "Powered by".
 */
export function frameworkGuidance(name: string): string {
  return `The agent framework you run on is ${name}. If you are asked which framework you run on, that is the answer.`;
}
