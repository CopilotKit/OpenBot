# OpenBot Desktop on a company network

What OpenBot Desktop needs from a network with a proxy, a firewall or HTTPS inspection, and what to
ask the network team for. For the server and the Helm charts, see [Deployment](deployment.md) and
[Configuration](configuration.md) (the server reads `HTTPS_PROXY`).

## A proxy

OpenBot Desktop reads the proxy from its environment: `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`,
in either case. Its own downloads use them, and it hands them to the setup tool it runs
(`INHERITED` in `desktop/src-tauri/src/local_eval.rs`). Neither reads the proxy set in Windows or
macOS network settings, so a proxy set only there is not used for sign-in or downloads.

- **Windows.** Set them as user environment variables, then quit OpenBot and open it again:
  `setx HTTPS_PROXY http://proxy.example.com:8080`, and the same for `HTTP_PROXY` and `NO_PROXY`.
- **Mac.** An app opened from the Dock or Finder does not see a shell's variables. Set them with
  `launchctl setenv HTTPS_PROXY http://proxy.example.com:8080` (and the others), then quit OpenBot
  and open it again. They last until you log out.
- **A proxy on this computer (`127.0.0.1`).** On Windows this stops setup for another reason; see
  the row in the [installer runbook](installer-runbook.md#when-something-goes-wrong) (#1861).

## HTTPS inspection

A proxy that inspects HTTPS re-signs every site with the company's own root certificate. OpenBot
Desktop checks certificates against the public roots it is built with, not the operating system's
store, and the setup tool it runs does the same (#4370). So, where HTTPS is inspected, sign-in stops
after a few seconds and setup's first download fails, with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` from
sign-in and `invalid peer certificate: UnknownIssuer` in `openbot-desktop.log`, while browsers on
the same computer work.

Until OpenBot Desktop trusts the operating system's store, ask the network team to leave the hosts
below out of inspection. The containers OpenBot runs on this computer have their own certificate
store too, so image downloads need the same exception.

## The hosts to allow

| Host                                                   | What for                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `api.operations.copilotkit.ai`                         | Signing in to your CopilotKit account during setup.                             |
| `downloads.copilotkit.ai`                              | The latest release, and OpenBot's copy of every container image, asked first.   |
| `api.github.com`, `github.com`                         | The latest release, when `downloads.copilotkit.ai` can't be reached.            |
| `ghcr.io`, `pkg-containers.githubusercontent.com`      | Images, when OpenBot's copy can't give one. GitHub lists its current addresses in its [meta API](https://api.github.com/meta) under `packages`. |
| `registry-1.docker.io`, `auth.docker.io`               | Images from Docker Hub, when OpenBot's copy can't give one. Docker lists the rest in its [allowlist](https://docs.docker.com/desktop/setup/allow-list/). |

Your AI provider's address (for example `api.openai.com` or `api.anthropic.com`) and the sites
your Bots work on are reached the same way, and need the same exceptions.
