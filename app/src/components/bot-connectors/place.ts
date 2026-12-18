/**
 * Where a Bot's Connectors are drawn: its own page under Bots, or its page in Bot admin. Add connector
 * opens, and comes back, in the same place, so a Bot admin who adds an app stays in Bot admin (on 17
 * Dec 2026 it was taken out to the Bot's page under Bots, both ways).
 */
export type ConnectorsPlace = "bots" | "bot-admin";
