import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ComputerPage } from "@/components/manage/computer-pages";

/**
 * One computer in Admin, opened from the list: whose it is, its state, and what can be done to it.
 * `bot` names the Bot of a seat on a shared computer, which shares the computer's id with the others.
 */
export const Route = createFileRoute("/_authed/admin/computers_/$computer")({
  validateSearch: z.object({ bot: z.string().min(1).optional() }),
  component: AdminComputerPage,
});

function AdminComputerPage() {
  const { computer } = Route.useParams();
  const { bot } = Route.useSearch();
  return <ComputerPage bot={bot} computer={computer} />;
}
