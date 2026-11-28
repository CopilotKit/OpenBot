import { createAllowList } from "./allow-list";
import { createChannelEmail, gmailFromEnv, imapFromEnv } from "./server";

const sharedSecret = process.env.OPENTAG_SHARED_SECRET;
const openBotAgentUrl = process.env.OPENBOT_AGENT_URL;
const publicUrl = process.env.PUBLIC_URL;

if (!sharedSecret || sharedSecret.length < 32) {
  console.error("OPENTAG_SHARED_SECRET must be set (≥32 characters).");
  process.exit(1);
}
if (!openBotAgentUrl || !publicUrl) {
  console.error("OPENBOT_AGENT_URL and PUBLIC_URL are required.");
  process.exit(1);
}

const gmail = gmailFromEnv(process.env);
const imapSmtp = gmail ? undefined : imapFromEnv(process.env);
const mailboxAddress =
  process.env.EMAIL_ADDRESS ??
  process.env.GMAIL_ADDRESS ??
  "mailbox@example.invalid";

const allowSeed = (process.env.EMAIL_ALLOW_FROM ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const channel = createChannelEmail({
  sharedSecret,
  openBotAgentUrl,
  publicUrl,
  mailboxId: process.env.GMAIL_USER_ID ?? mailboxAddress,
  mailboxAddress,
  sendMode: process.env.EMAIL_SEND_MODE === "auto" ? "auto" : "draft",
  port: process.env.PORT ? Number(process.env.PORT) : 8788,
  allowList: createAllowList(allowSeed),
  gmail,
  imapSmtp,
  label: process.env.GMAIL_LABEL,
});

const server = await channel.listen();
console.log(
  JSON.stringify({
    type: "channel-email-listening",
    port: server.port,
    provider: gmail ? "gmail" : imapSmtp ? "imap" : "none",
    sendMode: process.env.EMAIL_SEND_MODE === "auto" ? "auto" : "draft",
  }),
);
