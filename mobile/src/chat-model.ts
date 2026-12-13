import type {
  ModelCatalogue,
  ModelChoice,
  ModelChoiceInput,
  ModelOption,
} from "./api/generated/model";

const effortLabels: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

function effortLabel(effort: string) {
  return (
    effortLabels[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1)
  );
}

function acceptedEffort(
  option: ModelOption | undefined,
  effort?: string | null,
) {
  return effort && option?.efforts?.includes(effort) ? effort : null;
}

export type ChatModelOption = {
  label: string;
  value: string | null;
  input: ModelChoiceInput;
  chosen: boolean;
};

/** The conversation's model and effort choices, on the connection its replies already use. */
export function chatModelOptions(
  catalogue: Pick<
    ModelCatalogue,
    "source" | "default" | "models" | "connections"
  >,
  choice: ModelChoice,
) {
  const inherited = choice.defaultModel;
  const connection = choice.connection
    ? catalogue.connections?.find(({ id }) => id === choice.connection)
    : !choice.model && !choice.effort && inherited
      ? catalogue.connections?.find(
          (entry) =>
            entry.ready &&
            entry.source === inherited.source &&
            entry.models.some(({ id }) => id === inherited.model),
        )
      : undefined;
  const scope = connection ?? catalogue;
  const followsBot =
    !choice.connection &&
    !choice.model &&
    !choice.effort &&
    inherited?.source === scope.source;
  const current =
    scope.models.find(
      ({ id }) =>
        id === (choice.model ?? (followsBot ? inherited?.model : null)),
    ) ?? scope.models.find(({ id }) => id === scope.default);
  const chosen = acceptedEffort(
    current,
    followsBot ? inherited?.effort : choice.effort,
  );
  const defaultEffort = acceptedEffort(current, current?.defaultEffort);
  const running = chosen ?? defaultEffort;
  const modelLabel = current?.label ?? "Default model";

  function inputFor(
    model: ModelOption,
    effort: string | null,
    on: typeof connection | null = connection,
  ): ModelChoiceInput {
    const input = {
      model: model.id,
      effort: effort === model.defaultEffort ? null : effort,
    };
    if (on && (!on.isDefault || choice.connection))
      return { ...input, connection: on.id };
    if (model.id !== (on ?? catalogue).default) return input;
    return inherited ? { ...input, pinModel: true } : { ...input, model: null };
  }

  const modelOptions: ChatModelOption[] = scope.models.map((model) => ({
    value: model.id,
    label: model.label,
    chosen: current?.id === model.id,
    input: inputFor(model, acceptedEffort(model, chosen)),
  }));
  if (connection && !connection.isDefault) {
    modelOptions.push(
      ...catalogue.models.map((model) => ({
        value: model.id,
        label: `${model.label} · Default connection`,
        chosen: false,
        input: inputFor(model, acceptedEffort(model, chosen), null),
      })),
    );
  }
  const thinking: ChatModelOption[] = [];
  if (current?.efforts?.length) {
    const levels = defaultEffort ? current.efforts : [null, ...current.efforts];
    for (const level of levels) {
      thinking.push({
        value: level,
        label: level ? effortLabel(level) : "Default",
        chosen: level === (running ?? null),
        input: inputFor(current, level),
      });
    }
  }
  return {
    modelLabel,
    effortLabel: running ? effortLabel(running) : undefined,
    modelOptions,
    thinking,
  };
}
