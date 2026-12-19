import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCloudUpload,
  IconX,
} from "@/components/icons";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type {
  SkillUpload,
  SkillUploadOutcome,
} from "@/lib/api/generated/model";
import { failureSaid } from "@/lib/load-failure";
import {
  SKILL_UPLOAD_ACCEPT,
  uploadSkillsMutationOptions,
} from "@/lib/skills/mutations";
import { queryClient } from "@/query-client";

/**
 * Upload skill, on the Skills page beside New skill: a skill in the Agent Skills format, as Claude's
 * Download gives it (a zip of the skill's folder, or a `.skill`), a zip of several, or one SKILL.md.
 *
 * The OS file picker opens at once, with no screen of its own: picking the file is the whole
 * question, as in Claude's Customize > Skills. What became of each skill is said where the person is,
 * in one notice under the page's title, a line per skill, until they dismiss it or upload again.
 *
 * Returns the button for the page's action and the notice for the top of its content.
 */
export function useSkillUpload() {
  const picker = useRef<HTMLInputElement>(null);
  const upload = useMutation(uploadSkillsMutationOptions(queryClient));
  // Set where a file is picked, before the button redraws as Uploading: a second pick in the same
  // moment is not sent.
  const going = useRef(false);

  const action = (
    <>
      <input
        accept={SKILL_UPLOAD_ACCEPT}
        aria-label="Skill file"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be picked again, after it is changed on disk.
          event.target.value = "";
          if (!file || going.current) return;
          going.current = true;
          upload.mutate(file, {
            onSettled: () => {
              going.current = false;
            },
          });
        }}
        ref={picker}
        tabIndex={-1}
        type="file"
      />
      <Button
        disabled={upload.isPending}
        onClick={() => {
          if (!going.current) picker.current?.click();
        }}
        size="lg"
        variant="outline"
      >
        <IconCloudUpload />
        {upload.isPending ? "Uploading…" : "Upload skill"}
      </Button>
    </>
  );

  const name = upload.variables?.name ?? "the file";
  const notice =
    upload.isIdle ? null : upload.isPending ? null : upload.error ? (
      <Alert data-slot="skill-upload" variant="destructive">
        <IconAlertTriangle />
        <AlertTitle>Couldn't upload {name}</AlertTitle>
        <AlertDescription>{failureSaid(upload.error)}</AlertDescription>
        <Dismiss onClick={() => upload.reset()} />
      </Alert>
    ) : upload.data ? (
      <UploadNotice
        name={name}
        onDismiss={() => upload.reset()}
        result={upload.data}
      />
    ) : null;

  return { action, notice };
}

/** One upload's answer: a line per skill, then what was said about the upload as a whole. */
function UploadNotice({
  name,
  result,
  onDismiss,
}: {
  name: string;
  result: SkillUpload;
  onDismiss: () => void;
}) {
  const refused = result.skills.filter((skill) => skill.outcome === "refused");
  const none = refused.length === result.skills.length;
  const variant = none ? "destructive" : refused.length ? "warning" : "success";
  return (
    <Alert data-slot="skill-upload" variant={variant}>
      {variant === "success" ? <IconCircleCheck /> : <IconAlertTriangle />}
      <AlertTitle>
        {none
          ? `No skills were added from ${name}`
          : refused.length
            ? `Some skills in ${name} weren't added`
            : `Uploaded ${name}`}
      </AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-1">
          {result.skills.length === 0 ? (
            <li>OpenBot found no skill in it.</li>
          ) : null}
          {result.skills.map((skill) => (
            // A refused skill has no slug, and two may share a name; never both and the same reason.
            <li key={`${skill.name}:${skill.slug ?? ""}:${skill.reason ?? ""}`}>
              <OutcomeLine skill={skill} />
            </li>
          ))}
          {/* A note is the server's word on the upload (files it left out), never a failure. */}
          {result.notes.map(({ code, message }) => (
            <li className="text-muted-foreground" key={code}>
              {message}
            </li>
          ))}
        </ul>
      </AlertDescription>
      <Dismiss onClick={onDismiss} />
    </Alert>
  );
}

/**
 * What became of one skill. A saved one's name opens its page; an outcome this app doesn't know yet
 * reads as added, as the API asks.
 */
function OutcomeLine({ skill }: { skill: SkillUploadOutcome }) {
  const title = skill.title || skill.name;
  if (skill.outcome === "refused" || skill.slug === null)
    return (
      <>
        <span className="font-medium">{title}</span>: not added.
        {skill.reason ? ` ${skill.reason}` : null}
      </>
    );
  const named = (
    <Link
      className="font-medium"
      params={{ slug: skill.slug }}
      to="/skills/$slug"
    >
      {title}
    </Link>
  );
  if (skill.outcome === "updated") return <>{named}: updated.</>;
  if (skill.outcome === "unchanged")
    return <>{named}: no changes since your last upload.</>;
  return (
    <>
      {named}: added as /{skill.slug}.
    </>
  );
}

function Dismiss({ onClick }: { onClick: () => void }) {
  return (
    <AlertAction>
      <Button
        aria-label="Dismiss"
        onClick={onClick}
        size="icon-sm"
        variant="ghost"
      >
        <IconX />
      </Button>
    </AlertAction>
  );
}
