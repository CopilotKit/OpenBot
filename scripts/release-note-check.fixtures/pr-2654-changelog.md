**Before upgrading.**

- **Deprecated.** Each still works, answers with `Deprecation` and `Sunset` headers, and is
  removed no earlier than its sunset, and only once nothing uses it.
  - `GET /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId} query actions`: Sunset 2027-12-01.
    Send the actions in the body of `POST /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId}/read`
    (`readBotApp`) instead: fifty actions of 300 characters make an address longer than proxies carry.
  - `GET /api/v2/organizations/{organizationId}/people/{personId}/recording-titles`: Sunset 2027-12-01.
    Send the ids in the body of `POST /api/v2/organizations/{organizationId}/people/{personId}/recording-titles/read`
    (`readRecordingTitles`) instead.

**Smaller addresses.**

- **Lists travel in a body, not the address.** Reading an app for the actions a Bot needs, and the
  titles of the recordings a learned skill came from, now send their lists in a request body, so a
  long list never meets a proxy's limit on an address. The web app uses the new operations, and
  falls back to the old ones on a server from before them.
