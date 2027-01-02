Run applicable tests locally as you work. Avoid using GitHub Actions as an iterative development
environment. Keep your PR in draft until ready for review. Open with `gh pr create --draft`
(API: `draft=true`); once authorized for review, mark ready so applicable CI can validate the changes.
Security, policy, merge guards and applicable Desktop OS builds still run on drafts.

Report exact local test results. On macOS, use the [isolated Docker browser runner](../scripts/local-browser/README.md)
and list native or live checks that need a separate environment.

## What this changes

<!-- What it does, and why it is worth doing. -->

## Where it runs

OpenBot is deployed as several server processes behind a load balancer, serving a whole company.
Consecutive requests from the same person reach different processes, and the process that answered a
WebSocket upgrade is rarely the one that answers the next call on that conversation.

State that outlives a single request therefore has to be shared, or the change works on one machine
and stops working the moment there are two, without saying so. That failure is worse than not
shipping the feature: it passes review, passes CI, passes a local demo, and only surfaces as a Bot
that forgets, a question nobody can answer, or a boundary that never fires.

Answer these even when the answer is "none":

- [ ] **New state that outlives a request?** Where does it live? A `Map` or `Set` held in a module or
      a factory closure does not count as somewhere.
- [ ] **What happens on the second replica?** Name the concrete outcome, not "should be fine".
- [ ] **Anything serialised?** Say what stops two processes doing it at once. A unique index, a
      conditional update, or an advisory lock are answers. A check-then-write is not.
- [ ] **Anything fanned out to a browser?** Say how it reaches a socket held by another process.
- [ ] **New listener, port, or schedule?** Say how it is reached through the same ingress as the API,
      and what a hundred copies of it do.

Postgres is already there and is the default answer to all of the above: a table, a unique index, a
conditional update, `LISTEN`/`NOTIFY` for fan-out.

## Boundary and audit

- [ ] Every acting call still goes through the gateway: resolve, decide, audit, then act.
- [ ] New refusals and new failures each write a row.
- [ ] Nothing new is trusted from the client that the server can resolve itself.

## API and database

- [ ] This changes nothing under `api/`, no app's requests, no database change and no
      `release-policy.json`. Or it does, and it keeps every rule and ticks the checklist in
      [docs/api-and-migrations.md](https://github.com/CopilotKit/OpenBot/blob/main/docs/api-and-migrations.md): nothing a released app uses is
      removed, renamed or tightened in place, and no migration breaks a running server.

## A Bot can explain it

- [ ] This adds or changes nothing a person sees or does. Or its passage in `docs/` is in this pull
      request, and a new route is in `app/src/routes/-screen-guide.json` with its guide topic. Name
      the server's change that adds the guide entry: it lands with the pin move that brings this in.

## Changelog

<!--
The release note. The release copies it into CHANGELOG.md; never edit CHANGELOG.md yourself, CI
refuses a pull request that does. Write it for the person running OpenBot, deciding whether to
upgrade: what a deployment does differently afterwards. Put each line under a bold heading on a line
of its own, the way CHANGELOG.md does (**Before upgrading.**, **API.**, **OpenBot Desktop.**, or a
heading of your own), and name anything you deprecate in backticks with its sunset under
**Before upgrading.** Write none instead when nobody running OpenBot would notice.

**API.**

- **Added: what it is.** What a deployment does differently, and what to do about it.
-->

## Proof

<!-- What you ran, and what you saw. Screenshots or a recording for anything with a surface. -->
