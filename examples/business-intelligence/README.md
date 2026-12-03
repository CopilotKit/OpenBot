# Business Intelligence Bot

A Bot that answers everyday business questions ("What were bookings by region last quarter, and what
changed?") for people who don't work in analytics. It reads the numbers through a read-only data
connector, then draws the answer in the conversation: a headline figure with its change, a chart, and
where every figure came from.

Nothing in it is private to OpenBot's own engine. A Bot is its instructions plus the apps it is given,
and both reach every Bot the same way:

- **Its instructions** are the role description in [`bot.yaml`](bot.yaml). A built-in Bot runs on
  them; a connected AG-UI Bot receives them as its standing instructions on every run.
- **What it can draw** comes from the `render_ui` tool and the generative UI guide in the run's
  `context`, made from the component catalog the browser offers. Every Bot gets them.
- **The data** comes from the app it is given: any read-only connector. For the demo,
  [`sample-data/`](sample-data) serves a fictional company's sales data through MotherDuck's open-source
  DuckDB MCP server, read-only.

## Make it

1. Serve the sample data and reach it from OpenBot over https: [sample-data/README.md](sample-data/README.md).
2. In OpenBot, Apps, **Add custom MCP**, with the server's `/mcp` address. Its tools say they only
   read, so a Bot calls them without asking.
3. Bots, **New Bot**: name it "Business Intelligence" and paste `role_description` from
   [`bot.yaml`](bot.yaml) into Instructions. Give it the data app on its Apps page.
4. Ask it: "What were bookings by region last quarter, and what changed?" The figures it should
   show are in the sample data's "Expected answers".

## The same answer from an agent that knows nothing of OpenBot

[`stock-agent/`](stock-agent) is a Pydantic AI agent whose only instruction is "You are a helpful
assistant." Connected as a Bot with the same instructions and the same app, it finds the data tools,
queries them and draws the same kind of answer with `render_ui`. It records each run it is sent, so
you can see exactly what OpenBot offered: the Bot's instructions, the data app's tools, `render_ui`
and the generative UI guide.

## What it draws

Today, standard components in the chat: a Card with the headline figure, a Badge for the change, and
a Chart. `app/tests/a2ui-bi-answer.test.tsx` draws that answer in OpenBot's own conversation view, in
light and dark, checks a follow-up redraws it in place, and checks it reads back the same from
history. When a report panel and BI components (a KPI card, sections) are offered, the instructions
already tell the Bot to use them.
