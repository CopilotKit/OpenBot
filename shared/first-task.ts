import { BOT_TEMPLATES, type BotTemplate } from "./bot-templates";

export const HANDOFF_QUESTION = "What work takes up the most time each week?";
export const HANDOFF_CHOICES = [
  "Email and follow-ups",
  "Meeting prep",
  "Weekly reporting",
] as const;

export const PRIMARY_FIRST_TASK = {
  id: "handoff",
  title: "Find a job I can hand off",
  description: "Choose a piece of work a Bot could take on for me.",
  message: `Help me find a specific job I can hand off. Start with ask_person in this conversation; only I know which recurring work takes up my time. Ask “${HANDOFF_QUESTION}” as one part with the selectable options ${HANDOFF_CHOICES.join(", ")}. Let me choose or give my own answer. After my answer, use the proposed-Bot card to suggest a Bot for that job and wait for my approval before creating it.`,
} as const;

export const TEMPLATE_START_QUESTION = "What would you like to start with?";

export function templateFirstMessage(template: BotTemplate): string {
  return (
    template.firstTask?.trim() ||
    `Help me choose a first task. Your description: ${template.summary} Start with ask_person in this conversation. Ask “${TEMPLATE_START_QUESTION}” with one part and exactly three short, selectable options based on what you do. Phrase each option as a concrete first task you can help me with. Offer choices that are useful without assuming my accounts, projects or data. Let me choose or give my own answer, then wait for my response before starting.`
  );
}

export type FirstTask = typeof PRIMARY_FIRST_TASK;

export function firstTask(id: unknown): FirstTask | undefined {
  return id === PRIMARY_FIRST_TASK.id ? PRIMARY_FIRST_TASK : undefined;
}

type TemplateStarter = {
  id: `template-${string}`;
  title: string;
  template: BotTemplate;
};

export const TEMPLATE_STARTERS: readonly TemplateStarter[] = BOT_TEMPLATES.map(
  (template) => ({
    id: `template-${template.id}`,
    title: template.name,
    template,
  }),
);

export type SetupStarter = FirstTask | TemplateStarter;

export function setupStarter(id: unknown): SetupStarter | undefined {
  return (
    firstTask(id) ?? TEMPLATE_STARTERS.find((starter) => starter.id === id)
  );
}

export function firstTaskPath(task: SetupStarter): string {
  return `/channel/new?starter=${task.id}`;
}

export function firstTaskFromDestination(next: string | undefined) {
  if (!next?.startsWith("/channel/new?")) return undefined;
  const query = new URLSearchParams(next.slice("/channel/new?".length));
  return setupStarter(query.get("starter"));
}
