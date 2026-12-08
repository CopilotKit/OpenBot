import { useId, useState } from "react";
import {
  PRIMARY_FIRST_TASK,
  type SetupStarter,
  TEMPLATE_STARTERS,
} from "../../shared/first-task";
import {
  type Icon,
  IconCalendarTime,
  IconChartBar,
  IconListCheck,
  IconUsersGroup,
  IconZoomQuestion,
} from "./icons";
import { SetupOrb } from "./Sections";

const templateIcons: Partial<Record<string, Icon>> = {
  IconCalendarTime,
  IconChartBar,
  IconListCheck,
  IconUsersGroup,
  IconZoomQuestion,
};

export function firstTaskPreviewEnabled() {
  return import.meta.env.VITE_OPENBOT_FIRST_TASK_PREVIEW === "1";
}

export function FirstTaskChoices({
  disabled,
  duringInstall,
  onChoose,
  selected,
}: {
  disabled?: boolean;
  duringInstall?: boolean;
  onChoose(id: SetupStarter["id"]): void;
  selected?: SetupStarter["id"];
}) {
  const tooltipPrefix = useId();
  const [dismissed, setDismissed] = useState<SetupStarter["id"]>();
  const task = PRIMARY_FIRST_TASK;
  const primary = (
    <>
      <span className="mark-tile first-task-mark" aria-hidden>
        <SetupOrb size={25} />
        <span className="first-task-orb-plus">+</span>
      </span>
      <span className="tile-name">{task.title}</span>
      <span className="tile-summary">{task.description}</span>
    </>
  );
  return (
    <fieldset className="setup-panel first-task-choices" disabled={disabled}>
      <legend>What should your Bot do first?</legend>
      {duringInstall ? (
        <label className={selected === task.id ? "tile chosen" : "tile"}>
          <input
            className="tile-input"
            checked={selected === task.id}
            name="first-task"
            onChange={() => onChoose(task.id)}
            type="radio"
          />
          {primary}
        </label>
      ) : (
        <button
          className="tile"
          onClick={() => onChoose(task.id)}
          type="button"
        >
          {primary}
        </button>
      )}
      <p className="first-task-template-heading">Or create from a template</p>
      <ul className="first-task-template-options">
        {TEMPLATE_STARTERS.map(({ id, title, template }) => {
          const TemplateIcon = templateIcons[template.icon];
          const tooltipId = `${tooltipPrefix}-${id}`;
          const option = (
            <>
              {TemplateIcon ? (
                <TemplateIcon className="tile-option-icon" aria-hidden="true" />
              ) : null}
              {title}
            </>
          );
          return (
            <li
              key={id}
              onPointerEnter={() => setDismissed(undefined)}
              onFocus={() => setDismissed(undefined)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setDismissed(id);
              }}
            >
              {duringInstall ? (
                <label
                  className={
                    selected === id ? "tile-option chosen" : "tile-option"
                  }
                >
                  <input
                    className="tile-input"
                    aria-describedby={tooltipId}
                    checked={selected === id}
                    name="first-task"
                    onChange={() => onChoose(id)}
                    type="radio"
                  />
                  {option}
                </label>
              ) : (
                <button
                  className="tile-option"
                  aria-describedby={tooltipId}
                  onClick={() => onChoose(id)}
                  type="button"
                >
                  {option}
                </button>
              )}
              <span
                className="first-task-template-tooltip"
                data-dismissed={dismissed === id || disabled}
                id={tooltipId}
                role="tooltip"
              >
                {template.summary}
              </span>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
