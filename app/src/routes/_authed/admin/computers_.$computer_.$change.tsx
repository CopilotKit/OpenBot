import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import {
  ComputerChangePage,
  isComputerChange,
} from "@/components/manage/computer-pages";

/**
 * The page a change to one computer is confirmed on: Stop, Clear browser data, Reset or Update. Any
 * other word in the address goes back to the computer's page.
 */
export const Route = createFileRoute(
  "/_authed/admin/computers_/$computer_/$change",
)({
  validateSearch: z.object({ bot: z.string().min(1).optional() }),
  beforeLoad: ({ params, search }) => {
    if (!isComputerChange(params.change))
      throw redirect({
        to: "/admin/computers/$computer",
        params: { computer: params.computer },
        search: search.bot ? { bot: search.bot } : {},
        replace: true,
      });
  },
  component: AdminComputerChangePage,
});

function AdminComputerChangePage() {
  const { computer, change } = Route.useParams();
  const { bot } = Route.useSearch();
  // `beforeLoad` has sent anything else away.
  if (!isComputerChange(change)) return null;
  return <ComputerChangePage bot={bot} change={change} computer={computer} />;
}
