# OpenBot Recorder (browser extension)

## Deprecated

As of 8 December 2026, OpenBot is doing nothing more with the OpenBot Recorder browser extension.
Don't propose it, design on it, build on it or offer it as an option.

- **A Bot using the person's own signed-in browser** (`src/background/bot-browser/`, the consent
  page under `src/pages/allow/`, the tab mark in `src/content/bot-mark.ts`) is deprecated and off.
  No Bot is offered the `openbot_own_browser_*` tools, so no task ever reaches this extension. Its
  two API operations, `takeRecorderBrowserTask` and `finishRecorderBrowserTask`, are deprecated in
  the spec, sunset 2027-12-09. The code stays in place, unused. While it stays, "Let your Bots use
  this browser" is on for one person on one OpenBot (its scheme, host and port): another OpenBot, or
  another person there, is asked for anew, and the question names the OpenBot that asks. Connecting
  to the same OpenBot again keeps the answer; disconnecting ends a running task and an open
  question.
- **No Bot tells a person to install or connect the Recorder.** A Bot uses its own browser inside
  OpenBot, and a person teaches a Bot by showing it a task there (Skills, Teach a Bot).

The browser inside OpenBot, which a Bot works in and a person takes over to sign in, is not
affected.
