import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/**
 * A software factory as the Open Factory Spec defines it: a folder holding
 * `factory.yaml` and its workers. A run sends one goal through the factory's
 * blueprint stages; the factory's own state is what a person supervises, and
 * the worker threads are how stages happen to run.
 */

export const FactoryRunStatus = Schema.Literals([
  "draft",
  "queued",
  "running",
  "waiting_gate",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
]);
export type FactoryRunStatus = typeof FactoryRunStatus.Type;

export const FactoryStageRunStatus = Schema.Literals([
  "pending",
  "ready",
  "dispatching",
  "running",
  "waiting_gate",
  "succeeded",
  "routed",
  "failed",
  "skipped",
  "cancelled",
]);
export type FactoryStageRunStatus = typeof FactoryStageRunStatus.Type;

/** Which provider instance and model run a worker, resolved from its harness and `x-t3` binding. */
export const FactoryBinding = Schema.Struct({
  worker: Schema.String,
  role: Schema.String,
  instanceId: Schema.String,
  model: Schema.NullOr(Schema.String),
  /** The model's own options, such as reasoning effort, as `{ id, value }` pairs. */
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Json }))),
  harness: Schema.NullOr(Schema.String),
  runner: Schema.NullOr(Schema.String),
});
export type FactoryBinding = typeof FactoryBinding.Type;

export const FactoryStageEdge = Schema.Struct({
  to: Schema.String,
  /** The natural-language condition for taking this edge; null when it is unconditional. */
  when: Schema.NullOr(Schema.String),
});
export type FactoryStageEdge = typeof FactoryStageEdge.Type;

export const FactoryGateDefinition = Schema.Struct({
  name: Schema.String,
  prompt: Schema.String,
  outputs: Schema.String,
  when: Schema.NullOr(Schema.String),
});
export type FactoryGateDefinition = typeof FactoryGateDefinition.Type;

export const FactoryStage = Schema.Struct({
  name: Schema.String,
  worker: Schema.String,
  binding: Schema.NullOr(FactoryBinding),
  inputs: Schema.String,
  outputs: Schema.String,
  prompt: Schema.String,
  gates: Schema.Array(FactoryGateDefinition),
  edges: Schema.Array(FactoryStageEdge),
});
export type FactoryStage = typeof FactoryStage.Type;

/** Something wrong with a factory definition, in `file` when it is one file's. */
export const FactoryProblem = Schema.Struct({
  file: Schema.String,
  rule: Schema.String,
  message: Schema.String,
});
export type FactoryProblem = typeof FactoryProblem.Type;

/** One factory definition this server can run, with its stages and their resolved agents. */
export const FactoryTemplate = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  /** The folder the definition lives in, on this environment. */
  directory: Schema.String,
  /** Bundled templates are read-only; saving works on copies under the T3 home. */
  editable: Schema.Boolean,
  /** Content hash of the whole definition folder. A run pins one hash. */
  hash: Schema.String,
  /** How many saved versions of this factory there have been. */
  generation: Schema.Number,
  tagline: Schema.NullOr(Schema.String),
  bestFor: Schema.NullOr(Schema.String),
  stages: Schema.Array(FactoryStage),
  scorers: Schema.Array(Schema.String),
  problems: Schema.Array(FactoryProblem),
});
export type FactoryTemplate = typeof FactoryTemplate.Type;

export const FactoryTemplateFile = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});
export type FactoryTemplateFile = typeof FactoryTemplateFile.Type;

/** A template with every definition file, for the settings editor. */
export const FactoryTemplateDetail = Schema.Struct({
  template: FactoryTemplate,
  files: Schema.Array(FactoryTemplateFile),
});
export type FactoryTemplateDetail = typeof FactoryTemplateDetail.Type;

export const FactoryRunSummary = Schema.Struct({
  runId: Schema.String,
  factoryId: Schema.String,
  factoryName: Schema.String,
  title: Schema.String,
  goal: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  projectTitle: Schema.NullOr(Schema.String),
  projectPath: Schema.NullOr(Schema.String),
  status: FactoryRunStatus,
  currentStage: Schema.NullOr(Schema.String),
  stepCount: Schema.Number,
  openGates: Schema.Number,
  statusMessage: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
});
export type FactoryRunSummary = typeof FactoryRunSummary.Type;

/** One visit to one stage. A loop visits the same stage again as a new row. */
export const FactoryStageRun = Schema.Struct({
  id: Schema.Number,
  stage: Schema.String,
  worker: Schema.String,
  attempt: Schema.Number,
  status: FactoryStageRunStatus,
  binding: Schema.NullOr(FactoryBinding),
  /** The thread this stage runs in. A handle for inspection, never the state itself. */
  threadId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  inputArtifactIds: Schema.Array(Schema.String),
  outputArtifactId: Schema.NullOr(Schema.String),
  routeTo: Schema.NullOr(Schema.String),
  routeWhen: Schema.NullOr(Schema.String),
  routeDecidedBy: Schema.NullOr(Schema.String),
  routeRationale: Schema.NullOr(Schema.String),
  statusMessage: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  retryable: Schema.NullOr(Schema.Boolean),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
});
export type FactoryStageRun = typeof FactoryStageRun.Type;

/** The information that flows between stations. Bytes live on disk; this row is their record. */
export const FactoryArtifact = Schema.Struct({
  id: Schema.String,
  stageRunId: Schema.NullOr(Schema.Number),
  kind: Schema.String,
  name: Schema.String,
  bytes: Schema.Number,
  summary: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type FactoryArtifact = typeof FactoryArtifact.Type;

export const FactoryTransition = Schema.Struct({
  fromStage: Schema.NullOr(Schema.String),
  toStage: Schema.String,
  when: Schema.NullOr(Schema.String),
  decidedBy: Schema.String,
  rationale: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type FactoryTransition = typeof FactoryTransition.Type;

/** A checkpoint where the run waits for a person. Answering it is what advances the stage. */
export const FactoryGate = Schema.Struct({
  id: Schema.Number,
  stageRunId: Schema.Number,
  stage: Schema.String,
  name: Schema.String,
  prompt: Schema.String,
  expectedOutputs: Schema.String,
  status: Schema.Literals(["open", "answered", "cancelled"]),
  materialArtifactId: Schema.NullOr(Schema.String),
  decision: Schema.NullOr(Schema.String),
  feedback: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type FactoryGate = typeof FactoryGate.Type;

export const FactoryScore = Schema.Struct({
  scorerName: Schema.String,
  stageRunId: Schema.NullOr(Schema.Number),
  status: Schema.Literals(["in_flight", "scored", "failed"]),
  classification: Schema.NullOr(Schema.String),
  score: Schema.NullOr(Schema.Number),
  passingScore: Schema.NullOr(Schema.Number),
  outcome: Schema.NullOr(Schema.Literals(["pass", "fail"])),
  reason: Schema.NullOr(Schema.String),
});
export type FactoryScore = typeof FactoryScore.Type;

/** One persisted fact about a run, in the order it happened. */
export const FactoryEvent = Schema.Struct({
  seq: Schema.Number,
  runSeq: Schema.NullOr(Schema.Number),
  type: Schema.String,
  actor: Schema.String,
  stageRunId: Schema.NullOr(Schema.Number),
  payload: Schema.Json,
  createdAt: Schema.String,
});
export type FactoryEvent = typeof FactoryEvent.Type;

/** One run with everything a person supervises: stages, payloads, gates, and the event trail. */
export const FactoryRunDetail = Schema.Struct({
  run: FactoryRunSummary,
  /** The blueprint as pinned when the run started; later template edits do not reroute it. */
  stages: Schema.Array(FactoryStage),
  stageRuns: Schema.Array(FactoryStageRun),
  artifacts: Schema.Array(FactoryArtifact),
  transitions: Schema.Array(FactoryTransition),
  gates: Schema.Array(FactoryGate),
  scores: Schema.Array(FactoryScore),
  events: Schema.Array(FactoryEvent),
});
export type FactoryRunDetail = typeof FactoryRunDetail.Type;

/** What a client shows of factories: the templates that can run and the recent runs. */
export const FactorySnapshot = Schema.Struct({
  templates: Schema.Array(FactoryTemplate),
  runs: Schema.Array(FactoryRunSummary),
  openGates: Schema.Array(FactoryGate),
});
export type FactorySnapshot = typeof FactorySnapshot.Type;

export const FactoryTemplatesListInput = Schema.Struct({});

export const FactoryTemplateGetInput = Schema.Struct({ templateId: Schema.String });

/** One worker's agent for this run only, chosen in the template picker. */
export const FactoryWorkerOverride = Schema.Struct({
  worker: Schema.String,
  selection: ModelSelection,
});
export type FactoryWorkerOverride = typeof FactoryWorkerOverride.Type;

export const FactoryRunCreateInput = Schema.Struct({
  templateId: Schema.String,
  goal: TrimmedNonEmptyString,
  /** The project the factory works in: its id when known, else its folder. */
  projectId: Schema.optional(Schema.String),
  projectPath: Schema.optional(Schema.String),
  projectTitle: Schema.optional(Schema.String),
  overrides: Schema.optional(Schema.Array(FactoryWorkerOverride)),
});
export type FactoryRunCreateInput = typeof FactoryRunCreateInput.Type;

export const FactoryRunCreateResult = Schema.Struct({ runId: Schema.String });
export type FactoryRunCreateResult = typeof FactoryRunCreateResult.Type;

export const FactoryRunGetInput = Schema.Struct({ runId: Schema.String });

export const FactoryRunCancelInput = Schema.Struct({
  runId: Schema.String,
  reason: Schema.optional(Schema.String),
});

export const FactoryGateAnswerInput = Schema.Struct({
  gateId: Schema.Number,
  /** The gate's own answer vocabulary, such as `approved` or `revise`. */
  decision: TrimmedNonEmptyString,
  feedback: Schema.optional(Schema.String),
});

export const FactoryArtifactGetInput = Schema.Struct({ artifactId: Schema.String });

export const FactoryArtifactContent = Schema.Struct({
  artifact: FactoryArtifact,
  content: Schema.NullOr(Schema.String),
});
export type FactoryArtifactContent = typeof FactoryArtifactContent.Type;

export const FactoryRunsSubscribeInput = Schema.Struct({});

/**
 * Save one definition file. The save is planned first: an invalid definition
 * comes back with `changed: false` and its problems, and nothing is written.
 */
export const FactoryTemplateSaveInput = Schema.Struct({
  templateId: Schema.String,
  path: Schema.String,
  content: Schema.String,
});

export const FactoryTemplateSaveResult = Schema.Struct({
  changed: Schema.Boolean,
  hash: Schema.NullOr(Schema.String),
  generation: Schema.NullOr(Schema.Number),
  problems: Schema.Array(FactoryProblem),
});
export type FactoryTemplateSaveResult = typeof FactoryTemplateSaveResult.Type;

export class FactoryRequestError extends Schema.TaggedError<FactoryRequestError>()(
  "FactoryRequestError",
  { message: Schema.String },
) {}
