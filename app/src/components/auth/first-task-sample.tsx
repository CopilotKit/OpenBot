import AgentOrb from "@/components/agents/orb/agent-orb";
import { IconCheck } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  HANDOFF_CHOICES,
  HANDOFF_QUESTION,
} from "../../../../shared/first-task";

export function FirstTaskSample() {
  return (
    <figure className="w-full max-w-2xl">
      <figcaption className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm font-semibold">
        A Bot set up for the work that eats your week
        <Badge variant="outline">Sample</Badge>
      </figcaption>
      <HandoffSample />
    </figure>
  );
}

function HandoffSample() {
  return (
    <div className="grid gap-2.5 text-sm">
      <div className="flex items-start gap-2.5">
        <AgentOrb size="26px" />
        <Card className="flex-1 p-3">
          <h2 className="font-semibold">{HANDOFF_QUESTION}</h2>
          <ul className="mt-2 divide-y divide-border rounded-md border border-border">
            {HANDOFF_CHOICES.map((choice) => (
              <li className="px-2.5 py-1.5" key={choice}>
                {choice}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <p className="w-fit justify-self-end rounded-lg bg-background px-3 py-2">
        {HANDOFF_CHOICES[0]}
      </p>
      <div className="flex items-start gap-2.5">
        <AgentOrb size="26px" />
        <Card className="flex-1 p-3">
          <h2 className="font-semibold">Follow-up Bot</h2>
          <p className="mt-1 text-muted-foreground">
            Finds threads waiting on a reply and drafts your next message.
          </p>
          <p className="mt-2 flex items-center gap-1.5 text-xs">
            <IconCheck className="size-3.5" /> You decide whether to create it
          </p>
        </Card>
      </div>
    </div>
  );
}
