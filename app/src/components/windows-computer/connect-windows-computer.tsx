import { formatTime } from "@openbot/shared/time-text";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IconDeviceDesktop, IconPlugConnected } from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-shell";
import { copyText } from "@/components/settings/linked-accounts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { failureSaid } from "@/lib/load-failure";
import {
  createMyWindowsComputerMutationOptions,
  createWindowsComputerEnrollmentCodeMutationOptions,
} from "@/lib/windows-computer/mutations";
import type { WindowsComputer } from "@/lib/windows-computer/queries";

/** What the page says when no Windows computer is connected, in the person's words. */
export function connectWords(
  computer: Pick<WindowsComputer, "enrolled" | "canCreate">,
): {
  title: string;
  description: string;
} {
  if (computer.enrolled)
    return {
      title: "Your Windows computer isn't connected",
      description:
        "It connects to OpenBot by itself whenever it's on and you're signed in to it. If it was set up again, connect it with a new code.",
    };
  return computer.canCreate === true
    ? {
        title: "Set up your Windows computer",
        description:
          "Create one and OpenBot sets it up for you. To use a Windows computer you already have, make a code here and give it to OpenBot on that computer.",
      }
    : {
        title: "Connect your Windows computer",
        description:
          "Make a code here, then give it to OpenBot on your Windows computer. It connects to OpenBot by itself from then on, so OpenBot never has to reach into your network.",
      };
}

/**
 * What the page says while OpenBot manages the person's Windows computer (`machine`): how it's coming along, and no code,
 * since OpenBot refuses one for a computer it manages.
 */
export function managedWords(
  machine: NonNullable<WindowsComputer["machine"]>,
  canCreate = false,
): { title: string; description: string } {
  const title = "Your Windows computer";
  switch (machine.state) {
    case "creating":
      return {
        title,
        description:
          "OpenBot is creating your Windows computer. This takes a few minutes.",
      };
    case "failed":
      return {
        title,
        description: canCreate
          ? "OpenBot couldn't create your Windows computer. Create it again, or ask an admin to remove it."
          : "OpenBot couldn't create your Windows computer. Ask an admin to try again or remove it.",
      };
    case "removing":
      return {
        title,
        description: machine.error
          ? "OpenBot couldn't remove your Windows computer. Ask an admin to remove it again."
          : "OpenBot is removing your Windows computer.",
      };
    default:
      return {
        title,
        description:
          "Your Windows computer isn't connected right now. It connects to OpenBot by itself.",
      };
  }
}

/** The code's expiry, as the person reads it: a time of day. */
function until(expiresAt: string): string {
  return formatTime(expiresAt, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Create my Windows computer (`createMyWindowsComputer`): offered only where the server says the person may
 * (`canCreate`), which is never from a server older than it. Once the server takes it (202), the page reads the
 * computer again and shows it starting; a refusal says the server's own words under the buttons.
 */
function CreateMine({
  create,
  primary,
}: {
  create: ReturnType<typeof useCreateMine>;
  primary: boolean;
}) {
  return (
    <Button
      disabled={create.isPending}
      onClick={() => create.mutate()}
      type="button"
      variant={primary ? "default" : "outline"}
    >
      {create.isPending
        ? "Creating your Windows computer…"
        : "Create my Windows computer"}
    </Button>
  );
}

function useCreateMine() {
  const queryClient = useQueryClient();
  return useMutation(createMyWindowsComputerMutationOptions(queryClient));
}

/**
 * Connecting a Windows computer (`createWindowsComputerEnrollmentCode`): a one-time code, shown once, that OpenBot's
 * program on the Windows computer exchanges for its own credential. Shown where the Windows computer would be, while
 * none is connected; the page reads the computer again every few seconds and shows it once it connects.
 */
export function ConnectWindowsComputer({
  computer,
}: {
  computer: Pick<WindowsComputer, "enrolled" | "machine" | "canCreate">;
}) {
  const canCreate = computer.canCreate === true;
  const create = useCreateMine();
  const managed = computer.machine
    ? managedWords(computer.machine, canCreate)
    : null;
  const make = useMutation(
    createWindowsComputerEnrollmentCodeMutationOptions(),
  );
  const [copied, setCopied] = useState<boolean | null>(null);
  const words = connectWords(computer);
  const code = make.data;

  if (managed)
    return (
      <PageEmpty
        icon={IconDeviceDesktop}
        title={managed.title}
        {...(canCreate
          ? {
              action: (
                <div className="flex flex-col items-center gap-3">
                  <CreateMine create={create} primary />
                  {create.error ? (
                    <p className="text-destructive text-sm" role="alert">
                      {failureSaid(create.error)}
                    </p>
                  ) : null}
                </div>
              ),
            }
          : {})}
      >
        {managed.description}
      </PageEmpty>
    );

  return (
    <PageEmpty
      action={
        <div className="flex w-full max-w-md flex-col items-center gap-4">
          {code ? (
            <Field className="w-full text-left">
              <FieldLabel htmlFor="windows-computer-code">Code</FieldLabel>
              <div className="flex gap-2">
                <Input
                  className="font-mono"
                  id="windows-computer-code"
                  onFocus={(event) => event.currentTarget.select()}
                  readOnly
                  value={code.code}
                />
                <Button
                  onClick={async () =>
                    setCopied(await copyText(code.code, navigator.clipboard))
                  }
                  variant="outline"
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <FieldDescription>
                {copied === false
                  ? "Couldn't copy it. Select the code and copy it yourself."
                  : `Works once, until ${until(code.expiresAt)}. It isn't shown again: if it runs out, make a new one.`}
              </FieldDescription>
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {canCreate ? <CreateMine create={create} primary={!code} /> : null}
            <Button
              disabled={make.isPending}
              onClick={() => {
                setCopied(null);
                make.mutate();
              }}
              variant={code || canCreate ? "outline" : "default"}
            >
              {make.isPending
                ? "Making a code…"
                : code
                  ? "Make a new code"
                  : "Make a code"}
            </Button>
          </div>
          {make.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(make.error)}
            </p>
          ) : null}
          {create.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(create.error)}
            </p>
          ) : null}
        </div>
      }
      icon={computer.enrolled ? IconDeviceDesktop : IconPlugConnected}
      title={words.title}
    >
      {words.description}
    </PageEmpty>
  );
}
