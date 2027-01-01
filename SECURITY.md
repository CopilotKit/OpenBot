# Security policy

## Reporting a vulnerability

Report a security problem privately. Do not open a public issue, a pull request or a discussion:
until a fix ships, the report is a map of how to exploit the problem.

Use GitHub's private reporting: open this repository's **Security** tab and choose **Report a
vulnerability**. It reaches the maintainers only, and the fix and its advisory are tracked there.

Include what you can:

- what the problem lets someone do, and what they need first;
- the release or commit where you saw it, and whether it is the API server, the web app, OpenBot
  Desktop, OpenBot Mobile, the Recorder or a Bot's engine;
- the steps that reproduce it, or a proof of concept;
- anything you already know about a fix or a workaround.

## What happens next

A maintainer acknowledges the report in the private thread and says whether it is a security
problem. When it is, the fix goes out as a release and an advisory on the **Security** tab says
which releases carry it, what the problem is and what to do. A release with a security problem can
be raised as the security floor, which turns away the older apps that still have it; see
[docs/releasing.md](docs/releasing.md#security-floor).

## Supported versions

OpenBot serves every app released in the last 12 months, and an app works against any server released
in the last 12 months; the window is in
[docs/api-versioning.md](docs/api-versioning.md#the-12-month-support-window-and-minimum-app-versions).
A security fix ships in the current release, and the security floor is how an older release that has
the problem is turned away. OpenBot is open source and self-hosted, so update to the current release
to pick a fix up.

## Scope

This policy covers the code in this repository: the API server, the web app, OpenBot Desktop,
OpenBot Mobile, the Recorder and the built-in Bot engines. A problem in a connected agent, in a
plugin provider such as Composio or Arcade, or in a third-party dependency is theirs to report to;
tell us as well when OpenBot's use of it makes the problem worse.
