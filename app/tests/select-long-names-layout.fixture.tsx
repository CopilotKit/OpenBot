import { createRoot } from "react-dom/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * A select of names as long as OpenBot lets a Bot's or a team's be, drawn each way the app draws a
 * select, as a page of its own for select-long-names-layout.test.tsx to bundle and load in a
 * browser. `?shape=` picks one:
 *
 * - `fit`: as wide as its words, alone under a label in a form (a rule's Bot on Describe it in words).
 * - `full`: as wide as the form (a team's parent in its dialog, a check-in's Bot).
 * - `row`: as wide as its words, beside a row's words (a person's role on a team's page).
 * - `labelled`: a label drawn in the value beside the name (a dashboard's filter).
 */
const params = new URLSearchParams(location.search);
const shape = params.get("shape") ?? "fit";

const NAMES: Record<string, string> = {
  every: "Every Bot",
  words:
    "General Assistant for the Northwind Finance Operations and Quarterly Reporting",
  unbroken:
    "NorthwindFinanceOperationsQuarterlyReportingAndExpenseReviewAssistant2026",
  japanese:
    "北風フレイト株式会社経理部門の四半期決算報告書と経費精算と請求書の承認を担当するアシスタント",
  cyrillic:
    "Помощник отдела финансовых операций Северного ветра по квартальной отчётности",
};

function Names() {
  return (
    <Select defaultValue="unbroken" items={NAMES}>
      <SelectTrigger
        aria-label="Bot"
        className={shape === "full" ? "w-full" : undefined}
      >
        {shape === "labelled" ? (
          <SelectValue>
            {(value: string) => (
              <>
                <span className="text-muted-foreground">Bot</span>
                {NAMES[value]}
              </>
            )}
          </SelectValue>
        ) : (
          <SelectValue />
        )}
      </SelectTrigger>
      <SelectContent>
        {Object.entries(NAMES).map(([value, name]) => (
          <SelectItem key={value} value={value}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Page() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-2 p-4" id="frame">
      {shape === "row" ? (
        <div className="flex items-center gap-3">
          <span className="min-w-32 flex-1 text-sm">Alexandria Montgomery</span>
          <Names />
        </div>
      ) : (
        <>
          <span className="font-medium text-sm">Bot</span>
          <Names />
        </>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
