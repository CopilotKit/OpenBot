/**
 * PLACEHOLDER for Bot Admin's sidebar, which slice 4 builds at this path with these props (its
 * folders, its Bots, and + to add one). Draws nothing until then, so the pages beside it take the
 * width. Whichever of slice 1 and slice 4 lands second drops the other's copy of this file.
 */
export function BotAdminSidebar(_props: {
  currentBotId?: string;
  onHome: () => void;
  onPickBot: (botId: string) => void;
  onNewBot: (botId: string) => void;
}) {
  return null;
}
