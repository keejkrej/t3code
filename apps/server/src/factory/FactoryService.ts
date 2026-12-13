// Factories as a server domain: OFS definitions on disk, runs in FactoryStore,
// stages on threads through WorkflowAgents. Transports stay thin over this.
import {
  FactoryBinding,
  type FactoryArtifact,
  type FactoryArtifactContent,
  type FactoryEvent,
  type FactoryGate,
  type FactoryRunCreateInput,
  type FactoryRunCreateResult,
  type FactoryRunDetail,
  type FactoryRunSummary,
  type FactoryScore,
  type FactorySnapshot,
  type FactoryStage,
  type FactoryStageRun,
  type FactoryTemplate,
  type FactoryTemplateDetail,
  type FactoryTemplateSaveResult,
  type FactoryTransition,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import { bundledTemplateFiles, bundledTemplateIds } from "./bundledTemplates.generated.ts";
import {
  compileValidators,
  isFactoryFile,
  loadFactoryFromFiles,
  planFactory,
  type CompiledValidators,
  type FactoryFile,
  type FactoryPlan,
  type FactoryProviderCatalogEntry,
  type FactorySchemaDocs,
} from "./FactoryDefinition.ts";
import automationSchema from "./schemas/automation.schema.json" with { type: "json" };
import benchmarkSuiteSchema from "./schemas/benchmark-suite.schema.json" with { type: "json" };
import benchmarkTaskSchema from "./schemas/benchmark-task.schema.json" with { type: "json" };
import commonSchema from "./schemas/common.schema.json" with { type: "json" };
import factorySchema from "./schemas/factory.schema.json" with { type: "json" };
import runnerSchema from "./schemas/runner.schema.json" with { type: "json" };
import scorerSchema from "./schemas/scorer.schema.json" with { type: "json" };
import webhookSchema from "./schemas/webhook.schema.json" with { type: "json" };
import workerSchema from "./schemas/worker.schema.json" with { type: "json" };
import { driveFactoryRun } from "./FactoryExecutor.ts";
import * as FactoryStore from "./FactoryStore.ts";

export class FactoryError extends Schema.TaggedError<FactoryError>()("FactoryError", {
  message: Schema.String,
}) {}

const decodeBinding = Schema.decodeEffect(Schema.fromJsonString(FactoryBinding));
const decodeStringArrayJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));
const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const jsonText = (value: unknown): string => JSON.stringify(value);

// The packaged server has no schema or template files on disk next to its
// bundle, so the OFS schemas and bundled templates are imported into the
// JavaScript itself; only the user's seeded copies live on disk.
const factorySchemaDocs: FactorySchemaDocs = {
  automation: automationSchema,
  "benchmark-suite": benchmarkSuiteSchema,
  "benchmark-task": benchmarkTaskSchema,
  common: commonSchema,
  factory: factorySchema,
  runner: runnerSchema,
  scorer: scorerSchema,
  webhook: webhookSchema,
  worker: workerSchema,
};

const isFactoryError = Schema.is(FactoryError);

const toFactoryError = (cause: unknown): FactoryError =>
  isFactoryError(cause)
    ? cause
    : new FactoryError({ message: cause instanceof Error ? cause.message : String(cause) });

export class FactoryService extends Context.Service<
  FactoryService,
  {
    readonly listTemplates: Effect.Effect<ReadonlyArray<FactoryTemplate>, FactoryError>;
    readonly getTemplate: (
      templateId: string,
    ) => Effect.Effect<FactoryTemplateDetail, FactoryError>;
    readonly saveTemplateFile: (input: {
      readonly templateId: string;
      readonly path: string;
      readonly content: string;
    }) => Effect.Effect<FactoryTemplateSaveResult, FactoryError>;
    readonly createRun: (
      input: FactoryRunCreateInput,
    ) => Effect.Effect<FactoryRunCreateResult, FactoryError>;
    readonly getRun: (runId: string) => Effect.Effect<FactoryRunDetail, FactoryError>;
    readonly cancelRun: (runId: string, reason?: string) => Effect.Effect<void, FactoryError>;
    readonly answerGate: (input: {
      readonly gateId: number;
      readonly decision: string;
      readonly feedback?: string | undefined;
      readonly decidedBy: string;
    }) => Effect.Effect<void, FactoryError>;
    readonly getArtifact: (
      artifactId: string,
    ) => Effect.Effect<FactoryArtifactContent, FactoryError>;
    readonly snapshot: Effect.Effect<FactorySnapshot, FactoryError>;
    readonly subscribe: () => Stream.Stream<FactorySnapshot>;
  }
>()("t3/factory/FactoryService") {}

interface LoadedTemplate {
  readonly id: string;
  readonly directory: string;
  readonly editable: boolean;
  readonly plan: FactoryPlan;
  readonly files: ReadonlyArray<FactoryFile>;
  readonly generation: number;
  readonly versionId: number;
}

const make = Effect.gen(function* () {
  const store = yield* FactoryStore.FactoryStore;
  const agents = yield* WorkflowAgents;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;

  const validators: CompiledValidators = yield* Effect.try({
    try: () => compileValidators(factorySchemaDocs),
    catch: toFactoryError,
  });

  const readFilesRecursive: (
    dir: string,
    base?: string,
  ) => Effect.Effect<ReadonlyArray<FactoryFile>, PlatformError.PlatformError> = Effect.fnUntraced(
    function* (dir: string, base: string = dir) {
      const entries = yield* fs.readDirectory(dir);
      const files: Array<FactoryFile> = [];
      for (const name of entries) {
        const full = path.join(dir, name);
        const info = yield* fs.stat(full);
        if (info.type === "Directory") {
          files.push(...(yield* readFilesRecursive(full, base)));
        } else if (info.type === "File") {
          files.push({
            rel: full
              .slice(base.length + 1)
              .split(path.sep)
              .join("/"),
            content: yield* fs.readFileString(full),
          });
        }
      }
      return files;
    },
  );

  const listTemplateIdsBody = Effect.fn("FactoryService.listTemplateIds")(function* (root: string) {
    const exists = yield* fs.exists(root);
    if (!exists) return [] as ReadonlyArray<string>;
    const entries = yield* fs.readDirectory(root);
    const ids: Array<string> = [];
    for (const name of entries) {
      const hasFactory = yield* fs.exists(path.join(root, name, "factory.yaml"));
      if (hasFactory) ids.push(name);
    }
    return ids.toSorted();
  });
  const listTemplateIds = (root: string) =>
    listTemplateIdsBody(root).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

  // Bundled definitions are seeded into the user's factories folder once, so
  // editing a template never writes into the app installation.
  const seedBundled = Effect.gen(function* () {
    yield* fs.makeDirectory(config.factoriesDir, { recursive: true });
    for (const id of bundledTemplateIds) {
      const target = path.join(config.factoriesDir, id);
      if (yield* fs.exists(path.join(target, "factory.yaml"))) continue;
      for (const file of bundledTemplateFiles[id] ?? []) {
        const destination = path.join(target, ...file.rel.split("/"));
        yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
        yield* fs.writeFileString(destination, file.content);
      }
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not seed bundled factory templates.", { cause }),
    ),
  );

  const providerCatalog = Effect.gen(function* () {
    const available = yield* providers.getProviders;
    return available.map((provider): FactoryProviderCatalogEntry => ({
      instanceId: String(provider.instanceId),
      driver: String(provider.driver),
      enabled: provider.enabled,
      models: provider.models.map((model) => ({ slug: String(model.slug) })),
    }));
  });

  const loadTemplateBody = Effect.fn("FactoryService.loadTemplate")(function* (id: string) {
    yield* seedBundled;
    const userDir = path.join(config.factoriesDir, id);
    const inUserDir = yield* fs.exists(path.join(userDir, "factory.yaml"));
    // Seeding puts every bundled template in the user dir; the embedded copy
    // is the fallback when seeding could not write (read-only home).
    const bundledFiles = bundledTemplateFiles[id];
    if (!inUserDir && !bundledFiles) {
      return yield* new FactoryError({ message: `Factory template '${id}' was not found.` });
    }
    const files = inUserDir ? yield* readFilesRecursive(userDir) : (bundledFiles ?? []);
    const catalog = yield* providerCatalog;
    const plan = planFactory(loadFactoryFromFiles(files), validators, catalog);
    const version = yield* store.registerVersion({
      factoryId: id,
      hash: plan.hash,
      definitionJson: jsonText(plan),
      createdBy: "system",
      planSummary: `${plan.stages.length} stages, ${Object.keys(plan.workers).length} workers`,
      diagnostics: jsonText(plan.validation.errors),
    });
    return {
      id,
      directory: userDir,
      editable: inUserDir,
      plan,
      files,
      generation: version.generation,
      versionId: version.versionId,
    } satisfies LoadedTemplate;
  });

  const loadTemplate = (id: string) => loadTemplateBody(id).pipe(Effect.mapError(toFactoryError));

  const endpoint =
    <Args extends ReadonlyArray<unknown>, A, E>(fn: (...args: Args) => Effect.Effect<A, E>) =>
    (...args: Args) =>
      fn(...args).pipe(Effect.mapError(toFactoryError));

  const toTemplate = (loaded: LoadedTemplate): FactoryTemplate => ({
    id: loaded.id,
    name: loaded.plan.name,
    description: loaded.plan.description,
    directory: loaded.directory,
    editable: loaded.editable,
    hash: loaded.plan.hash,
    generation: loaded.generation,
    tagline: loaded.plan.tagline,
    bestFor: loaded.plan.bestFor,
    stages: loaded.plan.stages,
    scorers: loaded.plan.scorers.map((scorer) => scorer.name),
    problems: [...loaded.plan.validation.errors, ...loaded.plan.validation.warnings],
  });

  const activeDrives = yield* Ref.make<ReadonlySet<string>>(new Set());
  const spawnDrive = Effect.fn("FactoryService.spawnDrive")(function* (runId: string) {
    const claimed = yield* Ref.modify(activeDrives, (active) =>
      active.has(runId) ? [false, active] : [true, new Set([...active, runId])],
    );
    if (!claimed) return;
    yield* driveFactoryRun({ store, agents }, runId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Factory run drive stopped with an error.", { runId, cause }),
      ),
      Effect.ensuring(
        Ref.update(activeDrives, (active) => new Set([...active].filter((id) => id !== runId))),
      ),
      Effect.forkDetach,
    );
  });

  const listTemplatesEffect = Effect.gen(function* () {
    yield* seedBundled;
    const userIds = yield* listTemplateIds(config.factoriesDir);
    const bundledIds = bundledTemplateIds;
    const ids = [...new Set([...userIds, ...bundledIds])].toSorted();
    const templates: Array<FactoryTemplate> = [];
    for (const id of ids) {
      const loaded = yield* loadTemplate(id).pipe(Effect.option);
      if (loaded._tag === "Some") templates.push(toTemplate(loaded.value));
    }
    return templates;
  });

  const summarizeRun = (row: FactoryStore.FactoryRunRow, openGates: number): FactoryRunSummary => ({
    runId: row.run_id,
    factoryId: row.factory_id,
    factoryName: row.factory_id,
    title: row.title,
    goal: row.goal,
    projectId: row.project_id,
    projectTitle: row.project_title,
    projectPath: row.project_path,
    status: row.status,
    currentStage: row.current_stage,
    stepCount: Number(row.step_count),
    openGates,
    statusMessage: row.status_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  });

  const toGate = (row: FactoryStore.FactoryGateRow, stage: string): FactoryGate => ({
    id: Number(row.id),
    stageRunId: Number(row.stage_run_id),
    stage,
    name: row.gate_name,
    prompt: row.prompt,
    expectedOutputs: row.expected_outputs,
    status: row.status,
    materialArtifactId: row.material_artifact_id,
    decision: row.decision,
    feedback: row.feedback,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  });

  const makeSnapshot: Effect.Effect<FactorySnapshot, FactoryError> = Effect.gen(function* () {
    const templates = yield* listTemplatesEffect;
    const rows = yield* store.listRuns(50);
    const openGateRows = yield* store.listOpenGates;
    const liveRunIds = new Set(
      rows
        .filter(
          (row) =>
            row.status !== "cancelled" && row.status !== "failed" && row.status !== "succeeded",
        )
        .map((row) => row.run_id),
    );
    const openGates = openGateRows
      .filter((gate) => liveRunIds.has(gate.run_id))
      .map((gate) => toGate(gate, gate.stage_name));
    const counts = new Map<string, number>();
    for (const gate of openGates) {
      const runId = openGateRows.find((row) => Number(row.id) === gate.id)?.run_id;
      if (runId) counts.set(runId, (counts.get(runId) ?? 0) + 1);
    }
    const nameById = new Map(templates.map((template) => [template.id, template.name]));
    return {
      templates,
      runs: rows.map((row) => ({
        ...summarizeRun(row, counts.get(row.run_id) ?? 0),
        factoryName: nameById.get(row.factory_id) ?? row.factory_id,
      })),
      openGates,
    };
  }).pipe(Effect.mapError(toFactoryError));

  // Runs a previous process left in flight pick up where their rows say they were.
  yield* Effect.gen(function* () {
    const scan = yield* store.recoveryScan;
    for (const run of scan.activeRuns) {
      if (run.status === "queued" || run.status === "running") yield* spawnDrive(run.run_id);
    }
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Factory recovery scan failed.", { cause })),
    Effect.forkScoped,
  );

  return FactoryService.of({
    listTemplates: listTemplatesEffect.pipe(Effect.mapError(toFactoryError)),
    getTemplate: endpoint(
      Effect.fn("FactoryService.getTemplate")(function* (templateId: string) {
        const loaded = yield* loadTemplate(templateId);
        return {
          template: toTemplate(loaded),
          files: loaded.files
            .filter((file) => isFactoryFile(file.rel))
            .map((file) => ({ path: file.rel, content: file.content })),
        };
      }),
    ),
    saveTemplateFile: endpoint(
      Effect.fn("FactoryService.saveTemplateFile")(function* (input) {
        const loaded = yield* loadTemplate(input.templateId);
        const rel = input.path.replaceAll("\\", "/");
        const problem = (message: string): FactoryTemplateSaveResult => ({
          changed: false,
          hash: null,
          generation: null,
          problems: [{ file: rel, rule: "runtime", message }],
        });
        if (!loaded.editable) {
          return problem(
            "This template is bundled and read-only. Seeded copies under your factories folder are editable.",
          );
        }
        if (rel.startsWith("/") || rel.split("/").includes("..") || !isFactoryFile(rel)) {
          return problem(
            "Only factory definition files (factory.yaml, workers/, runners/, stages/, scorers/, automations/, skills/) can be saved here.",
          );
        }
        const candidate: Array<FactoryFile> = loaded.files.some((file) => file.rel === rel)
          ? loaded.files.map((file) => (file.rel === rel ? { rel, content: input.content } : file))
          : [...loaded.files, { rel, content: input.content }];
        const catalog = yield* providerCatalog;
        const plan = planFactory(loadFactoryFromFiles(candidate), validators, catalog);
        if (!plan.validation.ok) {
          return { changed: false, hash: null, generation: null, problems: plan.validation.errors };
        }
        const destination = path.join(loaded.directory, ...rel.split("/"));
        yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
        yield* fs.writeFileString(destination, input.content);
        const version = yield* store.registerVersion({
          factoryId: loaded.id,
          hash: plan.hash,
          definitionJson: jsonText(plan),
          createdBy: "human",
          planSummary: `${plan.stages.length} stages, ${Object.keys(plan.workers).length} workers`,
          diagnostics: jsonText(plan.validation.warnings),
        });
        yield* PubSub.publish(store.changes, "factories");
        return {
          changed: true,
          hash: plan.hash,
          generation: version.generation,
          problems: plan.validation.warnings,
        };
      }),
    ),
    createRun: endpoint(
      Effect.fn("FactoryService.createRun")(function* (input) {
        const loaded = yield* loadTemplate(input.templateId);
        if (!loaded.plan.validation.ok) {
          return yield* new FactoryError({
            message: `Factory '${input.templateId}' has definition problems: ${loaded.plan.validation.errors.map((error) => error.message).join("; ")}`,
          });
        }
        if (!input.projectId && !input.projectPath) {
          return yield* new FactoryError({ message: "Pick a project for the factory to work in." });
        }
        const overrides = new Map(
          (input.overrides ?? []).map((override) => [override.worker, override.selection]),
        );
        const stages = loaded.plan.stages.map((stage): FactoryStage => {
          const selection = overrides.get(stage.worker);
          if (!selection || !stage.binding) return stage;
          return {
            ...stage,
            binding: {
              ...stage.binding,
              instanceId: String(selection.instanceId),
              model: selection.model,
              ...(selection.options
                ? {
                    options: selection.options.map((option) => ({
                      id: option.id,
                      value: option.value,
                    })),
                  }
                : {}),
            },
          };
        });
        const effectivePlan = { ...loaded.plan, stages };
        const run = yield* store.createRun({
          factoryId: loaded.id,
          factoryVersionId: loaded.versionId,
          planJson: jsonText(effectivePlan),
          goal: input.goal,
          source: "composer",
          projectId: input.projectId,
          projectTitle: input.projectTitle,
          projectPath: input.projectPath,
        });
        yield* store.writeArtifact({
          runId: run.run_id,
          kind: "goal",
          name: "goal.md",
          content: input.goal,
          actor: "human",
        });
        yield* store.transitionRun(run.run_id, "queued", { actor: "human" });
        yield* spawnDrive(run.run_id);
        return { runId: run.run_id };
      }),
    ),
    getRun: endpoint(
      Effect.fn("FactoryService.getRun")(function* (runId: string) {
        const view = yield* store.getRunView(runId);
        if (!view)
          return yield* new FactoryError({ message: `Factory run ${runId} was not found.` });
        const planUnknown = yield* decodeUnknownJson(view.run.plan_json).pipe(
          Effect.orElseSucceed(() => null),
        );
        const stages: ReadonlyArray<FactoryStage> =
          typeof planUnknown === "object" &&
          planUnknown !== null &&
          !Array.isArray(planUnknown) &&
          Array.isArray((planUnknown as { stages?: unknown }).stages)
            ? (planUnknown as { stages: ReadonlyArray<FactoryStage> }).stages
            : [];
        const stageNameByRunId = new Map(
          view.stageRuns.map((stageRun) => [Number(stageRun.id), stageRun.stage_name]),
        );
        const stageRuns: Array<FactoryStageRun> = [];
        for (const stageRun of view.stageRuns) {
          const binding = yield* decodeBinding(stageRun.binding_json).pipe(
            Effect.orElseSucceed(() => null),
          );
          const inputArtifactIds = yield* decodeStringArrayJson(stageRun.input_artifact_ids).pipe(
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
          );
          stageRuns.push({
            id: Number(stageRun.id),
            stage: stageRun.stage_name,
            worker: stageRun.worker_name,
            attempt: Number(stageRun.attempt),
            status: stageRun.status,
            binding,
            threadId: stageRun.thread_id,
            turnId: stageRun.turn_id,
            inputArtifactIds,
            outputArtifactId: stageRun.output_artifact_id,
            routeTo: stageRun.route_to,
            routeWhen: stageRun.route_when,
            routeDecidedBy: stageRun.route_decided_by,
            routeRationale: stageRun.route_rationale,
            statusMessage: stageRun.status_message,
            errorCode: stageRun.error_code,
            retryable: stageRun.retryable === null ? null : Number(stageRun.retryable) !== 0,
            createdAt: stageRun.created_at,
            startedAt: stageRun.started_at,
            endedAt: stageRun.ended_at,
          });
        }
        const events: Array<FactoryEvent> = [];
        for (const event of view.events) {
          events.push({
            seq: Number(event.seq),
            runSeq: event.run_seq === null ? null : Number(event.run_seq),
            type: event.type,
            actor: event.actor,
            stageRunId: event.stage_run_id === null ? null : Number(event.stage_run_id),
            payload: yield* decodeJson(event.payload_json).pipe(Effect.orElseSucceed(() => null)),
            createdAt: event.created_at,
          });
        }
        const artifacts: ReadonlyArray<FactoryArtifact> = view.artifacts.map((artifact) => ({
          id: artifact.artifact_id,
          stageRunId: artifact.stage_run_id === null ? null : Number(artifact.stage_run_id),
          kind: artifact.kind,
          name: artifact.name,
          bytes: Number(artifact.bytes),
          summary: artifact.summary,
          createdAt: artifact.created_at,
        }));
        const transitions: ReadonlyArray<FactoryTransition> = view.transitions.map(
          (transition) => ({
            fromStage: transition.from_stage,
            toStage: transition.to_stage,
            when: transition.when_text,
            decidedBy: transition.decided_by,
            rationale: transition.rationale,
            createdAt: transition.created_at,
          }),
        );
        const scores: ReadonlyArray<FactoryScore> = view.scores.map((score) => ({
          scorerName: score.scorer_name,
          stageRunId: score.stage_run_id === null ? null : Number(score.stage_run_id),
          status: score.status,
          classification: score.classification,
          score: score.score,
          passingScore: score.passing_score,
          outcome: score.outcome === "pass" || score.outcome === "fail" ? score.outcome : null,
          reason: score.reason,
        }));
        return {
          run: summarizeRun(view.run, view.gates.filter((gate) => gate.status === "open").length),
          stages,
          stageRuns,
          artifacts,
          transitions,
          gates: view.gates.map((gate) =>
            toGate(gate, stageNameByRunId.get(Number(gate.stage_run_id)) ?? ""),
          ),
          scores,
          events,
        } satisfies FactoryRunDetail;
      }),
    ),
    cancelRun: endpoint(
      Effect.fn("FactoryService.cancelRun")(function* (runId: string, reason?: string) {
        const view = yield* store.getRunView(runId);
        if (!view)
          return yield* new FactoryError({ message: `Factory run ${runId} was not found.` });
        if (
          view.run.status === "succeeded" ||
          view.run.status === "failed" ||
          view.run.status === "cancelled"
        )
          return;
        const active = [...view.stageRuns]
          .reverse()
          .find((stageRun) =>
            ["ready", "dispatching", "running", "waiting_gate"].includes(stageRun.status),
          );
        if (active) {
          if (active.thread_id) {
            yield* agents
              .interrupt({ threadId: active.thread_id, turnId: active.turn_id ?? undefined })
              .pipe(Effect.ignore);
          }
          yield* store.transitionStage(Number(active.id), "cancelled").pipe(Effect.ignore);
        }
        yield* store
          .transitionRun(runId, "cancelled", {
            actor: "human",
            statusMessage: reason ?? "Cancelled by the supervisor.",
          })
          .pipe(Effect.ignore);
      }),
    ),
    answerGate: endpoint(
      Effect.fn("FactoryService.answerGate")(function* (input) {
        const gate = yield* store.answerGate({
          gateId: input.gateId,
          decision: input.decision,
          feedback: input.feedback,
          decidedBy: input.decidedBy,
        });
        yield* spawnDrive(gate.run_id);
      }),
    ),
    getArtifact: endpoint(
      Effect.fn("FactoryService.getArtifact")(function* (artifactId: string) {
        const found = yield* store.readArtifact(artifactId);
        if (!found)
          return yield* new FactoryError({
            message: `Factory artifact ${artifactId} was not found.`,
          });
        return {
          artifact: {
            id: found.row.artifact_id,
            stageRunId: found.row.stage_run_id === null ? null : Number(found.row.stage_run_id),
            kind: found.row.kind,
            name: found.row.name,
            bytes: Number(found.row.bytes),
            summary: found.row.summary,
            createdAt: found.row.created_at,
          },
          content: found.content,
        } satisfies FactoryArtifactContent;
      }),
    ),
    snapshot: makeSnapshot,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(store.changes);
          const safeSnapshot = makeSnapshot.pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Factory snapshot failed; sending an empty one.", { cause }).pipe(
                Effect.as({ templates: [], runs: [], openGates: [] } satisfies FactorySnapshot),
              ),
            ),
          );
          return Stream.concat(
            Stream.fromEffect(safeSnapshot),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => safeSnapshot)),
          );
        }),
      ),
  });
});

export const layer = Layer.effect(FactoryService, make);
