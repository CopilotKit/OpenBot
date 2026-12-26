# channel-email

OpenTag-shaped email front for OpenBot **Reaching you**.

**First-party Gmail** (OAuth, `users.watch` + Pub/Sub, `history.list`,
`messages.send`) is the preferred path. **IMAP + SMTP** with an app password is
the fallback. Outbound defaults to **draft / send-approval** mode.

It allow-lists only addresses that successfully send OpenBot's `link <code>`
(or were seeded), forwards their mail to OpenBot's OpenTag AG-UI agent, and
accepts proactive replies on `/openbot/deliver`. PDF attachments are normalised
into an attachment handoff note so a later bank-statement → check OCR → QBO
pipeline can consume them — this package does not run OCR.

This is **not** Composio/Arcade Gmail tools, and **not** SES inbound email
triggers. See [docs/channels/email.md](../docs/channels/email.md).

## Run (Gmail)

```bash
cd channel-email
export OPENTAG_SHARED_SECRET=…       # ≥32 chars; same as OpenBot
export OPENBOT_AGENT_URL=https://openbot.example/api/delivery/webhooks/opentag/agent
export PUBLIC_URL=https://email-front.example
export GOOGLE_CLIENT_ID=…
export GOOGLE_CLIENT_SECRET=…
export GMAIL_ACCESS_TOKEN=…
export GMAIL_REFRESH_TOKEN=…
export GMAIL_ADDRESS=bot@gmail.com
export GMAIL_PUBSUB_TOPIC=projects/example/topics/openbot-gmail
# optional: GMAIL_LABEL, GMAIL_TOKEN_EXPIRES_AT, EMAIL_SEND_MODE=draft|auto
bun src/index.ts
```

Point Google Pub/Sub push to `https://email-front.example/gmail/pubsub`.
The front renews the watch daily and checks for missed changes every minute.
Omit `GMAIL_PUBSUB_TOPIC` for polling only. Set `GMAIL_LABEL` to a Gmail label
ID (default `INBOX`). Each process starts at the current mailbox position.
Messages received while the process was offline are outside that range.

## Run (IMAP / SMTP fallback)

```bash
export EMAIL_ADDRESS=bot@example.com
export EMAIL_PASSWORD=…              # app password
export IMAP_HOST=imap.example.com
export SMTP_HOST=smtp.example.com
export EMAIL_IMAP_DRIVER=memory      # default until a real driver is wired
bun src/index.ts
# POST /imap/poll on a schedule, or call poll from your supervisor
```

On OpenBot:

```dotenv
OPENTAG_SHARED_SECRET=…   # same secret
OPENTAG_URL=https://email-front.example
```

## Safer defaults

- Allow-list only linking / named senders
- `EMAIL_SEND_MODE=draft` (default): `/openbot/deliver` enqueues; approve via
  `POST /openbot/approve-draft`
- Credentials never logged
- Inbound rate limit (30/minute by default)

## Server requirement

OpenBot's OpenTag sender parser must accept `email` beside `slack` and `teams`
(`parseChannelUser`). Until a published image does, inbound turns will not bind.
See [docs/channels/email.md](../docs/channels/email.md).
