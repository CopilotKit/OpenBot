import { newId } from "@/lib/new-id";
import type { FirstTask, SetupStarter } from "../../../../shared/first-task";

const prefix = "openbot:first-task:";
const launchPattern =
  /^(desktop-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function starterLaunchId(raw: unknown): string | undefined {
  return typeof raw === "string" && launchPattern.test(raw) ? raw : undefined;
}

export function authorizeStarterLaunch(task: SetupStarter, launch: string) {
  try {
    const key = prefix + launch;
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, task.id);
  } catch {
    // A browser that blocks storage can still start the same task from the conversation.
  }
}

export function templateLaunchState(
  templateId: string,
  launch: string | undefined,
) {
  if (!launch) return {};
  try {
    const saved = sessionStorage.getItem(prefix + launch);
    const marker = `template-${templateId}`;
    if (saved === marker) return { createKey: launch };
    if (saved?.startsWith(`${marker}:bot:`)) {
      const bot = saved.slice(marker.length + 5);
      if (!bot.startsWith("{")) return { chat: { agent: bot } };
      const state = JSON.parse(bot);
      if (typeof state.agent === "string" && typeof state.launch === "string")
        return { chat: { agent: state.agent, launch: state.launch } };
    }
  } catch {
    // The standard template form is still available.
  }
  return {};
}

export function completeTemplateLaunch(
  templateId: string,
  launch: string,
  agentId: string,
  firstTask: string,
) {
  const chat = { agent: agentId, launch: prepareBotFirstRun(firstTask) };
  try {
    sessionStorage.setItem(
      prefix + launch,
      `template-${templateId}:bot:${JSON.stringify(chat)}`,
    );
  } catch {
    // The Bot has already been created under the same idempotency key.
  }
  return chat;
}

export function starterLaunchState(
  task: FirstTask | undefined,
  launch: string | undefined,
): {
  channelId?: string;
  message?: string;
} {
  if (!launch) return {};
  try {
    const saved = sessionStorage.getItem(prefix + launch);
    if (saved?.startsWith("channel:")) return { channelId: saved.slice(8) };
    if (task && saved === task.id) return { message: task.message };
    if (saved?.startsWith("message:")) return { message: saved.slice(8) };
  } catch {
    // Keep the manual start available.
  }
  return {};
}

export function completeStarterLaunch(launch: string, channelId: string) {
  try {
    sessionStorage.setItem(prefix + launch, `channel:${channelId}`);
  } catch {
    // Channel creation already succeeded.
  }
}

const conversationPrefix = "openbot:starter-conversation:";

export function rememberHandoffConversation(channelId: string) {
  try {
    sessionStorage.setItem(conversationPrefix + channelId, "handoff");
  } catch {
    // The task can still run when browser storage is unavailable.
  }
}

export function isHandoffConversation(channelId: string | undefined) {
  try {
    return Boolean(
      channelId &&
        sessionStorage.getItem(conversationPrefix + channelId) === "handoff",
    );
  } catch {
    return false;
  }
}

export function prepareBotFirstRun(message: string): string {
  const run = newId();
  try {
    sessionStorage.setItem(prefix + run, `message:${message}`);
  } catch {
    // The created Bot can still be messaged normally.
  }
  return run;
}
