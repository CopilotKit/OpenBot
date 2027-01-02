import type { TaskItem } from "@openbot/shared/connector-results";
import { IconCheck } from "@/components/icons";
import { Badge } from "@/components/gallery/frame";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  Details,
  keyed,
  shortWhen,
} from "./parts";

/**
 * Issues and tasks as Linear, GitHub, Jira and Asana list them: done or not, the key, the title, its
 * status, who has it and when it is due. Done is the tick and a muted line, as the gallery's
 * checklist draws it, never struck through.
 */
export function TasksCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly TaskItem[];
  changed: boolean;
}) {
  const open = items.filter((item) => !item.done).length;
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={`${items.length} ${items.length === 1 ? "task" : "tasks"}${
        open !== items.length ? ` · ${open} open` : ""
      }`}
    >
      <CardRows>
        {keyed(items).map(([key, task]) => (
          <CardRow
            href={task.link}
            key={key}
            name={[task.key, task.title, task.status]
              .filter(Boolean)
              .join(", ")}
          >
            <span
              aria-hidden
              className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-md border ${
                task.done
                  ? "border-transparent bg-success text-background"
                  : "border-border"
              }`}
            >
              {task.done ? <IconCheck className="size-3" /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-start justify-between gap-2">
                <span
                  className={`min-w-0 break-words text-sm ${task.done ? "text-muted-foreground" : ""}`}
                >
                  <span className="sr-only">
                    {task.done ? "Done: " : "Open: "}
                  </span>
                  {task.key ? (
                    <span className="mr-1.5 font-mono text-xs text-muted-foreground">
                      {task.key}
                    </span>
                  ) : null}
                  {task.title}
                </span>
                {task.status ? (
                  <span className="shrink-0 whitespace-nowrap">
                    <Badge tone={task.done ? "positive" : "neutral"}>
                      {task.status}
                    </Badge>
                  </span>
                ) : null}
              </span>
              <Details
                parts={[
                  task.assignee,
                  task.due ? `Due ${shortWhen(task.due)}` : "",
                ]}
              />
            </span>
          </CardRow>
        ))}
      </CardRows>
    </ConnectorCardFrame>
  );
}
