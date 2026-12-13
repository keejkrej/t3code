import {
  type EnvironmentId,
  type FactoryGate,
  type FactoryRunDetail,
  type FactoryRunStatus,
  type FactoryStage,
  type FactoryStageRunStatus,
  type FactoryTemplate as FactoryTemplateType,
  type ModelSelection,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BanIcon,
  CheckIcon,
  FactoryIcon,
  FileTextIcon,
  PlayIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { FactoryDefinitionEditor } from "./FactoryDefinitionEditor";
import { StageAgentPicker } from "./StageAgentPicker";

type BadgeVariant = "secondary" | "info" | "warning" | "success" | "error" | "outline";

const statusVariant = (status: FactoryRunStatus | FactoryStageRunStatus): BadgeVariant => {
  switch (status) {
    case "running":
    case "dispatching":
      return "info";
    case "waiting_gate":
    case "blocked":
      return "warning";
    case "succeeded":
    case "routed":
      return "success";
    case "failed":
      return "error";
    case "queued":
    case "draft":
      return "secondary";
    default:
      return "outline";
  }
};

const statusLabel = (status: string): string => status.replaceAll("_", " ");

export default memo(function FactoryPage() {
  const gt = useGT();
  const projects = useProjects();
  const [pickedProjectId, setPickedProjectId] = useState<string>("");
  const project = projects.find((candidate) => candidate.id === pickedProjectId) ?? projects[0];
  const environmentId: EnvironmentId | null = project?.environmentId ?? null;

  const live = useEnvironmentQuery(
    environmentId ? serverEnvironment.factoryLive({ environmentId, input: {} }) : null,
  );
  const templates = live.data?.templates ?? [];
  const [pickedTemplateId, setPickedTemplateId] = useState<string>("");
  const template = templates.find((candidate) => candidate.id === pickedTemplateId) ?? templates[0];
  const [goal, setGoal] = useState("");
  const [overrideState, setOverrideState] = useState<{
    readonly templateId: string;
    readonly map: ReadonlyMap<string, ModelSelection>;
  }>({ templateId: "", map: new Map() });
  const overrides: ReadonlyMap<string, ModelSelection> =
    template && overrideState.templateId === template.id ? overrideState.map : new Map();
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [tab, setTab] = useState<"run" | "definition">("run");
  const [runError, setRunError] = useState<string | null>(null);
  const createRun = useAtomCommand(serverEnvironment.factoryCreateRun, {
    label: "factory create run",
    reportFailure: false,
  });

  const runs = live.data?.runs ?? [];
  const selectedRun = runs.find((run) => run.runId === selectedRunId) ?? runs[0] ?? null;
  const canRun =
    environmentId !== null &&
    template !== undefined &&
    goal.trim().length > 0 &&
    project !== undefined;

  const submit = async () => {
    if (!canRun || !environmentId || !template || !project) return;
    setRunError(null);
    const result = await createRun({
      environmentId,
      input: {
        templateId: template.id,
        goal: goal.trim(),
        projectId: String(project.id),
        projectPath: project.workspaceRoot,
        projectTitle: project.title,
        overrides: [...overrides.entries()].map(([worker, selection]) => ({ worker, selection })),
      },
    });
    if (result._tag === "Failure") {
      setRunError(gt`Could not start the factory. Check the run list for the server's message.`);
      return;
    }
    const created = Option.getOrUndefined(AsyncResult.value(result));
    if (created) {
      setSelectedRunId(created.runId);
      setGoal("");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <FactoryIcon aria-hidden className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-semibold">
          <T>Factory</T>
        </h1>
        <span className="text-xs text-muted-foreground">
          <T>Prompt the factory, not an agent.</T>
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant={tab === "run" ? "secondary" : "ghost"}
            onClick={() => setTab("run")}
          >
            <T>Runs</T>
          </Button>
          <Button
            size="sm"
            variant={tab === "definition" ? "secondary" : "ghost"}
            onClick={() => setTab("definition")}
          >
            <T>Definition</T>
          </Button>
        </div>
      </header>

      {projects.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FactoryIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No projects on this machine</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>A factory works inside a project. Add one from the sidebar first.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : tab === "definition" && environmentId && template ? (
        <FactoryDefinitionEditor environmentId={environmentId} templateId={template.id} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-80 shrink-0 flex-col border-r border-border max-lg:hidden">
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-4 p-4">
                <section className="flex flex-col gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>Project</T>
                  </h2>
                  <Select
                    value={project ? String(project.id) : ""}
                    onValueChange={(value) => setPickedProjectId(value ?? "")}
                  >
                    <SelectTrigger aria-label={gt`Project the factory works in`}>
                      <SelectValue>{project?.title ?? gt`Pick a project`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {projects.map((candidate) => (
                        <SelectItem key={candidate.id} value={String(candidate.id)}>
                          {candidate.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {project ? (
                    <p className="break-all font-mono text-2xs text-muted-foreground">
                      {project.workspaceRoot}
                    </p>
                  ) : null}
                </section>

                <section className="flex flex-col gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>Factory template</T>
                  </h2>
                  {live.isPending && !live.data ? (
                    <Skeleton className="h-8 w-full" />
                  ) : templates.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No factory templates on this environment yet.</T>
                    </p>
                  ) : (
                    <Select
                      value={template?.id ?? ""}
                      onValueChange={(value) => setPickedTemplateId(value ?? "")}
                    >
                      <SelectTrigger aria-label={gt`Factory template`}>
                        <SelectValue>{template?.name ?? gt`Pick a factory`}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {templates.map((candidate) => (
                          <SelectItem key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  )}
                  {template ? (
                    <TemplateSummary
                      template={template}
                      environmentId={environmentId}
                      projectId={project ? String(project.id) : null}
                      overrides={overrides}
                      onOverride={(worker, selection) =>
                        setOverrideState((current) => ({
                          templateId: template.id,
                          map: new Map(
                            current.templateId === template.id ? current.map : new Map(),
                          ).set(worker, selection),
                        }))
                      }
                    />
                  ) : null}
                </section>

                <section className="flex flex-col gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>What should the factory build?</T>
                  </h2>
                  <Textarea
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                    placeholder={gt`Describe the outcome, for example: Add a GET /health endpoint that returns the service status, with a test.`}
                    rows={5}
                  />
                  <Button disabled={!canRun} onClick={() => void submit()}>
                    <PlayIcon aria-hidden />
                    <T>Run factory</T>
                  </Button>
                  {runError ? (
                    <p className="text-xs text-destructive-foreground">{runError}</p>
                  ) : null}
                  {live.error ? (
                    <p className="text-xs text-destructive-foreground">{live.error}</p>
                  ) : null}
                </section>

                <section className="flex flex-col gap-1">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    <T>Runs</T>
                  </h2>
                  {runs.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>No runs yet. The first goal you send starts one.</T>
                    </p>
                  ) : (
                    runs.map((run) => (
                      <button
                        key={run.runId}
                        type="button"
                        onClick={() => setSelectedRunId(run.runId)}
                        className={cn(
                          "flex flex-col gap-1 rounded-md border px-2.5 py-2 text-left",
                          selectedRun?.runId === run.runId
                            ? "border-ring bg-accent/40"
                            : "border-border bg-background hover:bg-accent/25",
                        )}
                      >
                        <span className="line-clamp-2 text-xs font-medium">{run.title}</span>
                        <span className="flex items-center gap-1.5">
                          <Badge variant={statusVariant(run.status)} size="sm">
                            {statusLabel(run.status)}
                          </Badge>
                          {run.openGates > 0 ? (
                            <Badge variant="warning" size="sm">
                              {run.openGates} <T>waiting on you</T>
                            </Badge>
                          ) : null}
                          <span className="text-2xs text-muted-foreground">
                            {formatRelativeTimeLabel(run.updatedAt, Date.now())}
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </section>
              </div>
            </ScrollArea>
          </div>

          <div className="min-w-0 flex-1">
            {environmentId && selectedRun ? (
              <FactoryRunView environmentId={environmentId} runId={selectedRun.runId} />
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FactoryIcon />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>The factory floor is empty</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>
                      Pick a template, describe what you want, and the factory runs its stations
                      here where you can watch every handoff.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

const TemplateSummary = memo(function TemplateSummary(props: {
  readonly template: FactoryTemplateType;
  readonly environmentId: EnvironmentId | null;
  readonly projectId: string | null;
  readonly overrides: ReadonlyMap<string, ModelSelection>;
  readonly onOverride: (worker: string, selection: ModelSelection) => void;
}) {
  const { template } = props;
  return (
    <div className="flex flex-col gap-2">
      {template.tagline ? (
        <p className="text-xs text-muted-foreground">{template.tagline}</p>
      ) : null}
      {template.problems.length > 0 ? (
        <div className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/8 px-2 py-1.5 text-2xs">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
          <span>
            {template.problems[0]?.message}
            {template.problems.length > 1 ? ` (+${template.problems.length - 1})` : ""}
          </span>
        </div>
      ) : null}
      <ol className="flex flex-col gap-1.5">
        {template.stages.map((stage: FactoryStage) => (
          <li key={stage.name} className="rounded-md border border-border px-2.5 py-2">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-medium">{stage.name}</span>
              <span className="text-muted-foreground">{stage.worker}</span>
              {stage.gates.length > 0 ? (
                <Badge variant="warning" size="sm">
                  <T>gate</T>
                </Badge>
              ) : null}
            </div>
            {props.environmentId && stage.binding ? (
              <div className="mt-1.5">
                <StageAgentPicker
                  environmentId={props.environmentId}
                  projectId={props.projectId}
                  binding={stage.binding}
                  override={props.overrides.get(stage.worker)}
                  onChange={(selection) => props.onOverride(stage.worker, selection)}
                />
              </div>
            ) : (
              <p className="mt-1 text-2xs text-muted-foreground">
                {stage.binding ? `${stage.binding.instanceId} · ${stage.binding.model ?? ""}` : ""}
              </p>
            )}
            <p className="mt-1 flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
              {stage.edges.map((edge) => (
                <span
                  key={`${edge.to}:${edge.when ?? ""}`}
                  className="inline-flex items-center gap-0.5"
                >
                  <ArrowRightIcon aria-hidden className="size-3" />
                  {edge.to}
                </span>
              ))}
            </p>
          </li>
        ))}
      </ol>
      {template.scorers.length > 0 ? (
        <p className="text-2xs text-muted-foreground">
          <T>Scored by</T> {template.scorers.join(", ")}
        </p>
      ) : null}
    </div>
  );
});

const FactoryRunView = memo(function FactoryRunView(props: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const gt = useGT();
  const detail = useEnvironmentQuery(
    serverEnvironment.factoryRun({
      environmentId: props.environmentId,
      input: { runId: props.runId },
    }),
  );
  const cancelRun = useAtomCommand(serverEnvironment.factoryCancelRun, {
    label: "factory cancel run",
  });
  const [selectedStage, setSelectedStage] = useState<string | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);

  if (detail.isPending && !detail.data) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {detail.error ?? gt`This run could not be read.`}
      </p>
    );
  }
  const data: FactoryRunDetail = detail.data;
  const latestByStage = new Map<string, (typeof data.stageRuns)[number]>();
  for (const stageRun of data.stageRuns) latestByStage.set(stageRun.stage, stageRun);
  const activeStage = data.stageRuns.findLast((stageRun) =>
    ["dispatching", "running", "waiting_gate"].includes(stageRun.status),
  );
  const shownStage = selectedStage ?? activeStage?.stage ?? data.stageRuns.at(-1)?.stage ?? null;
  const shownStageRun = shownStage ? (latestByStage.get(shownStage) ?? null) : null;
  const terminal =
    data.run.status === "succeeded" ||
    data.run.status === "failed" ||
    data.run.status === "cancelled";

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold">{data.run.title}</h2>
            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{data.run.goal}</p>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
              <Badge variant={statusVariant(data.run.status)} size="sm">
                {statusLabel(data.run.status)}
              </Badge>
              <span>{data.run.factoryName}</span>
              <span>·</span>
              <span>{data.run.projectTitle ?? data.run.projectPath ?? ""}</span>
              <span>·</span>
              <span>
                {data.run.stepCount} <T>station visits</T>
              </span>
            </p>
            {data.run.statusMessage ? (
              <p className="mt-1 text-xs text-warning-foreground">{data.run.statusMessage}</p>
            ) : null}
          </div>
          {!terminal ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void cancelRun({
                  environmentId: props.environmentId,
                  input: { runId: props.runId },
                })
              }
            >
              <BanIcon aria-hidden />
              <T>Cancel run</T>
            </Button>
          ) : null}
        </div>

        <FactoryGates environmentId={props.environmentId} detail={data} />

        <div className="flex flex-wrap items-stretch gap-2">
          {data.stages.map((stage, index) => {
            const stageRun = latestByStage.get(stage.name);
            const status = stageRun?.status ?? "pending";
            const isShown = shownStage === stage.name;
            return (
              <div key={stage.name} className="flex items-stretch gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedStage(stage.name)}
                  className={cn(
                    "flex w-44 flex-col gap-1 rounded-md border px-3 py-2.5 text-left",
                    isShown
                      ? "border-ring bg-accent/40"
                      : "border-border bg-background hover:bg-accent/25",
                    (status === "running" || status === "dispatching") && "border-info/50",
                  )}
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    {(status === "running" || status === "dispatching") && (
                      <Spinner className="size-3" />
                    )}
                    {stage.name}
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    {stageRun?.binding
                      ? `${stageRun.binding.instanceId} · ${stageRun.binding.model ?? ""}`
                      : stage.worker}
                  </span>
                  <span className="flex items-center gap-1">
                    <Badge variant={statusVariant(status)} size="sm">
                      {statusLabel(status)}
                    </Badge>
                    {stageRun && stageRun.attempt > 1 ? (
                      <span className="text-2xs text-muted-foreground">×{stageRun.attempt}</span>
                    ) : null}
                  </span>
                  {stageRun?.routeTo ? (
                    <span className="flex items-center gap-0.5 text-2xs text-muted-foreground">
                      <ArrowRightIcon aria-hidden className="size-3" />
                      {stageRun.routeTo}
                      {stageRun.routeDecidedBy ? ` · ${stageRun.routeDecidedBy}` : ""}
                    </span>
                  ) : null}
                </button>
                {index < data.stages.length - 1 ? (
                  <ArrowRightIcon
                    aria-hidden
                    className="my-auto size-4 shrink-0 text-muted-foreground"
                  />
                ) : null}
              </div>
            );
          })}
          <div className="flex items-center gap-2">
            <ArrowRightIcon aria-hidden className="size-4 text-muted-foreground" />
            <span
              className={cn(
                "rounded-md border px-3 py-2.5 text-xs font-medium",
                data.run.status === "succeeded"
                  ? "border-success/50 bg-success/8"
                  : "border-border text-muted-foreground",
              )}
            >
              <T>End</T>
            </span>
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0">
            {shownStageRun ? (
              <StageInspector
                environmentId={props.environmentId}
                detail={data}
                stageRun={shownStageRun}
                selectedArtifactId={selectedArtifactId}
                onSelectArtifact={setSelectedArtifactId}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>Pick a station to see what it received, produced, and decided.</T>
              </p>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              <T>Factory log</T>
            </h3>
            <ol className="flex flex-col gap-1">
              {[...data.events]
                .reverse()
                .slice(0, 80)
                .map((event) => (
                  <li
                    key={event.seq}
                    className="rounded-md border border-border px-2.5 py-1.5 text-2xs"
                  >
                    <span className="font-medium">{event.type}</span>{" "}
                    <span className="text-muted-foreground">
                      {event.actor} · {formatRelativeTimeLabel(event.createdAt, Date.now())}
                    </span>
                    {event.type === "stage.activity" &&
                    typeof event.payload === "object" &&
                    event.payload !== null &&
                    "message" in event.payload ? (
                      <span className="mt-0.5 block text-muted-foreground">
                        {String(event.payload.message)}
                      </span>
                    ) : null}
                  </li>
                ))}
            </ol>
          </div>
        </div>
      </div>
    </ScrollArea>
  );
});

const FactoryGates = memo(function FactoryGates(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: FactoryRunDetail;
}) {
  const gt = useGT();
  const answerGate = useAtomCommand(serverEnvironment.factoryAnswerGate, {
    label: "factory answer gate",
    reportFailure: false,
  });
  const [feedbackByGate, setFeedbackByGate] = useState<ReadonlyMap<number, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const open = props.detail.gates.filter((gate) => gate.status === "open");
  if (open.length === 0) return null;

  const answer = async (gate: FactoryGate, decision: string) => {
    setError(null);
    const feedback = feedbackByGate.get(gate.id)?.trim();
    const result = await answerGate({
      environmentId: props.environmentId,
      input: {
        gateId: gate.id,
        decision,
        ...(feedback ? { feedback } : {}),
      },
    });
    if (result._tag === "Failure") setError(gt`The answer could not be recorded. Try again.`);
  };

  return (
    <div className="flex flex-col gap-2">
      {open.map((gate) => (
        <div key={gate.id} className="rounded-md border border-warning/50 bg-warning/8 px-3 py-2.5">
          <p className="text-xs font-semibold">
            <T>Waiting on you</T> · {gate.stage} · {gate.name}
          </p>
          <p className="mt-1 text-sm">{gate.prompt}</p>
          <p className="mt-0.5 text-2xs text-muted-foreground">{gate.expectedOutputs}</p>
          <Textarea
            className="mt-2"
            rows={2}
            value={feedbackByGate.get(gate.id) ?? ""}
            onChange={(event) =>
              setFeedbackByGate((current) => new Map(current).set(gate.id, event.target.value))
            }
            placeholder={gt`Feedback for a revision (optional when approving)`}
          />
          <div className="mt-2 flex gap-1.5">
            <Button size="sm" onClick={() => void answer(gate, "approved")}>
              <CheckIcon aria-hidden />
              <T>Approve</T>
            </Button>
            <Button size="sm" variant="outline" onClick={() => void answer(gate, "revise")}>
              <T>Send back to revise</T>
            </Button>
          </div>
          {error ? <p className="mt-1 text-xs text-destructive-foreground">{error}</p> : null}
        </div>
      ))}
    </div>
  );
});

const StageInspector = memo(function StageInspector(props: {
  readonly environmentId: EnvironmentId;
  readonly detail: FactoryRunDetail;
  readonly stageRun: FactoryRunDetail["stageRuns"][number];
  readonly selectedArtifactId: string | null;
  readonly onSelectArtifact: (artifactId: string) => void;
}) {
  const { detail, stageRun } = props;
  const stage = detail.stages.find((candidate) => candidate.name === stageRun.stage);
  const stageArtifacts = detail.artifacts.filter(
    (artifact) =>
      artifact.stageRunId === stageRun.id || stageRun.inputArtifactIds.includes(artifact.id),
  );
  const shownArtifactId =
    props.selectedArtifactId ?? stageRun.outputArtifactId ?? stageArtifacts.at(-1)?.id ?? null;
  const artifact = useEnvironmentQuery(
    shownArtifactId
      ? serverEnvironment.factoryArtifact({
          environmentId: props.environmentId,
          input: { artifactId: shownArtifactId },
        })
      : null,
  );
  const score = detail.scores.findLast((entry) => entry.stageRunId === stageRun.id);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="text-sm font-semibold">{stageRun.stage}</h3>
        <Badge variant={statusVariant(stageRun.status)} size="sm">
          {statusLabel(stageRun.status)}
        </Badge>
        <span className="text-2xs text-muted-foreground">
          {stageRun.worker}
          {stageRun.binding
            ? ` · ${stageRun.binding.instanceId} · ${stageRun.binding.model ?? ""}`
            : ""}
          {stageRun.threadId ? ` · ${stageRun.threadId.slice(0, 8)}` : ""}
        </span>
        {score ? (
          <Badge
            variant={
              score.outcome === "pass"
                ? "success"
                : score.outcome === "fail"
                  ? "error"
                  : "secondary"
            }
            size="sm"
          >
            {score.scorerName}: {score.classification ?? score.status}
          </Badge>
        ) : null}
      </div>
      {stageRun.statusMessage ? (
        <p className="rounded-md border border-warning/40 bg-warning/8 px-2.5 py-2 text-xs">
          {stageRun.statusMessage}
        </p>
      ) : null}
      {stageRun.routeTo ? (
        <p className="text-xs text-muted-foreground">
          <T>Went to</T> <span className="font-medium text-foreground">{stageRun.routeTo}</span>
          {stageRun.routeWhen ? (
            <>
              {" "}
              · <T>when</T> {stageRun.routeWhen}
            </>
          ) : null}
          {stageRun.routeRationale ? (
            <span className="block">{stageRun.routeRationale}</span>
          ) : null}
        </p>
      ) : null}
      {stage ? (
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="rounded-md border border-border px-2.5 py-2">
            <p className="font-medium text-muted-foreground">
              <T>Declared inputs</T>
            </p>
            <p className="mt-1 whitespace-pre-wrap">{stage.inputs}</p>
          </div>
          <div className="rounded-md border border-border px-2.5 py-2">
            <p className="font-medium text-muted-foreground">
              <T>Declared outputs</T>
            </p>
            <p className="mt-1 whitespace-pre-wrap">{stage.outputs}</p>
          </div>
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Information in and out</T>
        </h4>
        <div className="flex flex-wrap gap-1.5">
          {stageArtifacts.map((entry) => (
            <Button
              key={entry.id}
              size="sm"
              variant={shownArtifactId === entry.id ? "secondary" : "outline"}
              onClick={() => props.onSelectArtifact(entry.id)}
            >
              <FileTextIcon aria-hidden />
              {entry.name}
              <span className="text-muted-foreground">
                {entry.kind} · {entry.bytes} B
              </span>
            </Button>
          ))}
        </div>
        <div className="rounded-md border border-border px-3 py-2.5">
          {artifact.isPending ? (
            <Skeleton className="h-20 w-full" />
          ) : artifact.data?.content ? (
            <ChatMarkdown text={artifact.data.content} cwd={detail.run.projectPath ?? ""} />
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>Nothing to show for this artifact yet.</T>
            </p>
          )}
        </div>
      </div>
    </div>
  );
});
