import { BotMaker } from "@/components/bots/bot-maker";
import {
  closeBotMaker,
  useBotMakerRequest,
  useGoToNewBot,
} from "@/lib/bot-maker";

/**
 * New Bot for the whole app, opened from anywhere with `openBotMaker` (a Bot's Duplicate, the + that
 * makes a Bot), mounted once in the app's frame. Made, it takes the person to the new Bot.
 */
export function BotMakerHost() {
  const request = useBotMakerRequest();
  const goToNewBot = useGoToNewBot();
  return (
    <BotMaker
      agentAddress={request?.agentAddress}
      copyFrom={request?.copyFrom}
      key={request?.key ?? 0}
      onClose={closeBotMaker}
      onCreated={goToNewBot}
      open={request !== null}
      opener={request?.opener}
      startOn={request?.startOn}
      template={request?.template}
    />
  );
}
