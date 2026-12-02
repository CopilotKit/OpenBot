import { createFileRoute, redirect } from "@tanstack/react-router";
import { AddGithubRepositoryPage } from "@/components/settings/github-sources";

/**
 * GitHub's page, Add a repository: a repository whose events can start work, on a screen of its
 * own beside GitHub's page. Only GitHub has repositories, so any other app's address opens that
 * app's own page.
 */
export const Route = createFileRoute(
  "/_authed/_app/connections/$key_/repositories/new",
)({
  beforeLoad: ({ params }) => {
    if (params.key !== "github") {
      throw redirect({ to: "/connections/$key", params: { key: params.key } });
    }
  },
  component: AddGithubRepositoryPage,
});
