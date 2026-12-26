# Email (Reaching you)

Two-way personal messaging with a Bot through email: the person connects **Gmail
(first-party OAuth)** or an **IMAP/SMTP** mailbox under **Reaching you**, emails
the one-time `link <code>` from an allow-listed address, and only those senders
are allow-listed afterwards. Outbound replies default to **draft mode** until
the owner approves a send.

## What this is not

| Existing | Relationship |
| --- | --- |
| Composio / Arcade Gmail tools | Bot *tool* plugins (`GMAIL_REPLY_TO_THREAD`, …). Issues such as #889 are approval UX for that path — not a Reaching you destination. |
| SES → SNS inbound email triggers | Starts a routine from `trigger-<id>@…`. See [configuration.md](../configuration.md#inbound-email-triggers). |
| SMTP for org invitations | Transactional invite mail (`SMTP_HOST` / `MAIL_FROM`). |

## What this repository ships

| Piece | Where |
| --- | --- |
| API contract | `connectEmailDestination`, transport `email` in `api/openapi/notifications.yaml` |
| Web UI | Bot → **Reaching you** → **Connect Email** |
| OpenTag-shaped front | [`channel-email/`](../../channel-email/) |
| Notification routing | Settings → Notifications lists Email once the deployment offers it |

## First-party Gmail setup

1. Create a Google Cloud project.
2. Enable the **Gmail API**.
3. Configure the **OAuth consent screen** ( External or Internal as appropriate).
   Scopes: `https://www.googleapis.com/auth/gmail.send`,
   `https://www.googleapis.com/auth/gmail.readonly` (or `gmail.modify` if you
   manage labels).
4. Create an OAuth **Web application** client; add the redirect URI the OpenBot
   server / app will use for `connectEmailDestination`.
5. Create a **Pub/Sub** topic; grant `gmail-api-push@system.gserviceaccount.com`
   publish rights; create a push subscription to
   `https://<channel-email>/gmail/pubsub`.
6. Set deployment secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and after
   connect, encrypted refresh tokens in OpenBot's secure store (never returned
   to the client).

7. Set `GMAIL_PUBSUB_TOPIC` on the front to the full topic name, such as
   `projects/example/topics/openbot-gmail`. The front renews the watch daily.
   Without a topic it polls once a minute. Each restart begins at the current
   mailbox position, so it skips mail received during downtime.

Inbound path: `users.watch` → Pub/Sub push → `history.list` catch-up →
`messages.get`. Polling `history.list` on a timer is the fallback when Pub/Sub
is unavailable.

Outbound: `users.messages.send` with `threadId` plus `In-Reply-To` /
`References`. In draft mode, create a draft (or hold in `channel-email`'s draft
queue) until the owner approves.

Optional: a Gmail **label ID** (default `INBOX`) so the Bot only handles chosen mail (`label` on
`connectEmailDestination` / `GMAIL_LABEL` on the front).

## IMAP / SMTP fallback

For non-Gmail mailboxes, connect with an app password (`provider: imap`). The
bundled IMAP/SMTP adapter is in memory for testing. A deployment needs to
supply a real `ImapSmtpApi` adapter for polling unseen mail and sending via
SMTP. Prefer Gmail API when the mailbox is Google-hosted.

## Safer defaults

- **Allow-list only linking / named senders.** Everyone else is refused.
- **Draft / send-approval by default.** Nothing sends without owner OK unless
  `sendMode: auto` / `EMAIL_SEND_MODE=auto`.
- **Credentials never round-trip.** Tokens and app passwords are accepted once
  and never returned.
- **Attachment handoff.** Inbound PDFs are described as handoff rows so a later
  bank-statement → check OCR → QBO pipeline can consume them. That pipeline is
  out of scope for this channel.
- **Away notifications on local Desktop still need a reachable server.**

## How it fits the existing pairing

Slack and Teams reach OpenBot through [OpenTag](https://github.com/CopilotKit/OpenTag).
`channel-email` speaks that same contract for email. Point OpenBot's
`OPENTAG_URL` at it, and set the same `OPENTAG_SHARED_SECRET` on both sides.

Prefer the **server-held** `connectEmailDestination` path when the OpenBot
server image implements it (tokens encrypted on the server). The
`channel-email` front is for deployments that pair email the OpenTag way.

## What the OpenBot server image must do

The public tree no longer contains `server/` ([#1530](https://github.com/CopilotKit/OpenBot/pull/1530)).
Apply the same ideas used for Slack/Teams (and Telegram in #2390) to the private
image build:

1. **`ChatTransport` / `BindingTransport`** — add `"email"`.
2. **`parseChannelUser`** — accept provider `email` (`email:<mailboxId>:<fromAddress>`).
3. **`createOpenTagTransport.send`** — pass `platform: "email"` to `/openbot/deliver`.
4. **`listNotificationTransports`** — include `email` when Gmail OAuth or the
   email front is configured.
5. **`connectEmailDestination`** — exchange Google OAuth code (or validate IMAP
   credentials), store secrets encrypted, create a delivery challenge with
   transport `email`, return `{ mailbox, provider, code, command, sendMode, expiresAt }`.
   On inbound link mail from an allow-listed address, bind the destination.
6. **Database** — `delivery_bindings.transport` is already text; no migration
   required. Keep 12-month API compatibility as in
   [api-and-migrations.md](../api-and-migrations.md).

Until those land, the UI shows Email only when the deployment lists it, and
`channel-email` can still be developed against a server that has the parser
change.

## Related

- Tracking issue: [#2406](https://github.com/CopilotKit/OpenBot/issues/2406)
- Telegram Reaching you (shape reference): [#2390](https://github.com/CopilotKit/OpenBot/pull/2390)
