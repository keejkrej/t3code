import {
  type EnvironmentId,
  type FactoryBinding,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { memo } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";

const EMPTY_PROVIDERS: ReadonlyArray<never> = [];

/**
 * One station's agent: the same picker a chat uses, scoped to a worker instead
 * of a thread. The choice is a run override; the template keeps its default.
 */
export const StageAgentPicker = memo(function StageAgentPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string | null;
  readonly binding: FactoryBinding;
  readonly override: ModelSelection | undefined;
  readonly disabled?: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(props.environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? EMPTY_PROVIDERS;
  const instanceEntries: ReadonlyArray<ProviderInstanceEntry> = providerInstanceEntriesFor(
    providers,
    settings,
    props.projectId as ProjectId | null,
  );
  const instanceId = (props.override?.instanceId ?? props.binding.instanceId) as ProviderInstanceId;
  const model = props.override?.model ?? props.binding.model ?? "";
  const rawOptions = props.override?.options ?? props.binding.options ?? [];
  const options = rawOptions.flatMap(
    (option): ReadonlyArray<{ id: string; value: string | boolean }> =>
      typeof option.value === "string" || typeof option.value === "boolean"
        ? [{ id: option.id, value: option.value }]
        : [],
  );
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    instanceId,
    model,
  );
  const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <ProviderModelPicker
        environmentId={props.environmentId}
        disabled={props.disabled === true}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={modelOptionsByInstance}
        isComposerOwned={false}
        onInstanceModelChange={(nextInstance, nextModel) => {
          props.onChange(createModelSelection(nextInstance, nextModel));
        }}
      />
      {entry ? (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={model}
          modelOptions={options.map((option) => ({ id: option.id, value: option.value }))}
          allowPromptInjectedEffort={false}
          includePlanAgent={selectsPlanAgent(options as never)}
          disabled={props.disabled === true}
          onModelOptionsChange={(nextOptions) =>
            props.onChange(createModelSelection(instanceId, model, nextOptions))
          }
        />
      ) : null}
    </div>
  );
});
