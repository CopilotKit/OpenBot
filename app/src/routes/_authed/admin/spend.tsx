import { createFileRoute } from "@tanstack/react-router";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";

/** Admin settings, Monthly spend, in the new design: every Bot's spend this month against its limit. */
export const Route = createFileRoute("/_authed/admin/spend")({
  component: MonthlySpendPage,
});
