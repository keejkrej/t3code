// The factory's durable state. Every mutation commits its projection rows and
// its event in one transaction, then notifies subscribers. Transitions are
// guarded here, so no caller can put a run in a state the executor rejects.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- artifact content hashing has no sync Effect counterpart.
import * as NodeCrypto from "node:crypto";

import type { FactoryRunStatus, FactoryStageRunStatus } from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { PersistenceSqlError, toPersistenceSqlError } from "../persistence/Errors.ts";

export class FactoryTransitionError extends Schema.TaggedError<FactoryTransitionError>()(
  "FactoryTransitionError",
  { kind: Schema.String, from: Schema.String, to: Schema.String },
) {
  override get message(): string {
    return `Illegal factory ${this.kind} transition: ${this.from} -> ${this.to}.`;
  }
}

export class FactoryNotFoundError extends Schema.TaggedError<FactoryNotFoundError>()(
  "FactoryNotFoundError",
  { what: Schema.String, id: Schema.String },
) {
  override get message(): string {
    return `Factory ${this.what} ${this.id} was not found.`;
  }
}

export type FactoryStoreError = FactoryTransitionError | FactoryNotFoundError | PersistenceSqlError;

export const RUN_TRANSITIONS: Readonly<Record<FactoryRunStatus, ReadonlyArray<FactoryRunStatus>>> =
  {
    draft: ["queued", "cancelled"],
    queued: ["running", "cancelled"],
    running: ["waiting_gate", "blocked", "succeeded", "failed", "cancelled"],
    waiting_gate: ["running", "blocked", "failed", "cancelled"],
    blocked: ["running", "queued", "failed", "cancelled"],
    succeeded: [],
    failed: [],
    cancelled: [],
  };

export const STAGE_TRANSITIONS: Readonly<
  Record<FactoryStageRunStatus, ReadonlyArray<FactoryStageRunStatus>>
> = {
  pending: ["ready", "skipped", "cancelled"],
  ready: ["dispatching", "skipped", "cancelled"],
  dispatching: ["running", "failed", "cancelled"],
  running: ["waiting_gate", "succeeded", "failed", "cancelled"],
  waiting_gate: ["succeeded", "failed", "cancelled"],
  succeeded: ["routed"],
  routed: [],
  failed: [],
  skipped: [],
  cancelled: [],
};

export interface FactoryRunRow {
  readonly run_id: string;
  readonly factory_id: string;
  readonly factory_version_id: number | bigint;
  readonly project_id: string | null;
  readonly project_title: string | null;
  readonly project_path: string | null;
  readonly goal: string;
  readonly title: string;
  readonly source: string;
  readonly status: FactoryRunStatus;
  readonly current_stage: string | null;
  readonly plan_json: string;
  readonly step_count: number | bigint;
  readonly status_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

export interface FactoryStageRunRow {
  readonly id: number | bigint;
  readonly run_id: string;
  readonly stage_name: string;
  readonly worker_name: string;
  readonly attempt: number | bigint;
  readonly status: FactoryStageRunStatus;
  readonly binding_json: string;
  readonly input_artifact_ids: string;
  readonly output_artifact_id: string | null;
  readonly dispatch_key: string | null;
  readonly thread_id: string | null;
  readonly turn_id: string | null;
  readonly route_to: string | null;
  readonly route_when: string | null;
  readonly route_decided_by: string | null;
  readonly route_rationale: string | null;
  readonly status_message: string | null;
  readonly error_code: string | null;
  readonly retryable: number | bigint | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

export interface FactoryArtifactRow {
  readonly artifact_id: string;
  readonly run_id: string;
  readonly stage_run_id: number | bigint | null;
  readonly kind: string;
  readonly name: string;
  readonly rel_path: string;
  readonly content_hash: string;
  readonly bytes: number | bigint;
  readonly summary: string | null;
  readonly created_at: string;
}

export interface FactoryGateRow {
  readonly id: number | bigint;
  readonly run_id: string;
  readonly stage_run_id: number | bigint;
  readonly gate_name: string;
  readonly prompt: string;
  readonly expected_outputs: string;
  readonly when_text: string | null;
  readonly status: "open" | "answered" | "cancelled";
  readonly material_artifact_id: string | null;
  readonly decision: string | null;
  readonly feedback: string | null;
  readonly decided_by: string | null;
  readonly created_at: string;
  readonly decided_at: string | null;
}

export interface FactoryEventRow {
  readonly seq: number | bigint;
  readonly run_id: string | null;
  readonly run_seq: number | bigint | null;
  readonly type: string;
  readonly actor: string;
  readonly stage_run_id: number | bigint | null;
  readonly payload_json: string;
  readonly created_at: string;
}

export interface FactoryRunViewRows {
  readonly run: FactoryRunRow;
  readonly stageRuns: ReadonlyArray<FactoryStageRunRow>;
  readonly artifacts: ReadonlyArray<FactoryArtifactRow>;
  readonly transitions: ReadonlyArray<{
    readonly from_stage: string | null;
    readonly to_stage: string;
    readonly when_text: string | null;
    readonly decided_by: string;
    readonly rationale: string | null;
    readonly created_at: string;
  }>;
  readonly gates: ReadonlyArray<FactoryGateRow>;
  readonly scores: ReadonlyArray<{
    readonly stage_run_id: number | bigint | null;
    readonly scorer_name: string;
    readonly status: "in_flight" | "scored" | "failed";
    readonly classification: string | null;
    readonly score: number | null;
    readonly passing_score: number | null;
    readonly outcome: string | null;
    readonly reason: string | null;
  }>;
  readonly events: ReadonlyArray<FactoryEventRow>;
}

export class FactoryStore extends Context.Service<
  FactoryStore,
  {
    /** Run ids as they change, plus `factories` when a definition version is saved. */
    readonly changes: PubSub.PubSub<string>;
    readonly registerVersion: (input: {
      readonly factoryId: string;
      readonly hash: string;
      readonly definitionJson: string;
      readonly createdBy: string;
      readonly planSummary?: string | undefined;
      readonly diagnostics?: string | undefined;
    }) => Effect.Effect<
      { readonly versionId: number; readonly generation: number; readonly created: boolean },
      FactoryStoreError
    >;
    readonly currentGeneration: (factoryId: string) => Effect.Effect<number, FactoryStoreError>;
    readonly createRun: (input: {
      readonly factoryId: string;
      readonly factoryVersionId: number;
      readonly planJson: string;
      readonly goal: string;
      readonly source: string;
      readonly projectId?: string | undefined;
      readonly projectTitle?: string | undefined;
      readonly projectPath?: string | undefined;
    }) => Effect.Effect<FactoryRunRow, FactoryStoreError>;
    readonly getRun: (runId: string) => Effect.Effect<FactoryRunRow | null, FactoryStoreError>;
    readonly listRuns: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<FactoryRunRow>, FactoryStoreError>;
    readonly transitionRun: (
      runId: string,
      to: FactoryRunStatus,
      options?: { readonly actor?: string; readonly statusMessage?: string | null },
    ) => Effect.Effect<FactoryRunRow, FactoryStoreError>;
    readonly beginStage: (input: {
      readonly runId: string;
      readonly stage: string;
      readonly worker: string;
      readonly bindingJson: string;
      readonly inputArtifactIds: ReadonlyArray<string>;
    }) => Effect.Effect<FactoryStageRunRow, FactoryStoreError>;
    readonly getStageRun: (
      id: number,
    ) => Effect.Effect<FactoryStageRunRow | null, FactoryStoreError>;
    readonly transitionStage: (
      id: number,
      to: FactoryStageRunStatus,
      fields?: {
        readonly dispatchKey?: string | undefined;
        readonly threadId?: string | undefined;
        readonly turnId?: string | undefined;
        readonly outputArtifactId?: string | undefined;
        readonly statusMessage?: string | null | undefined;
        readonly errorCode?: string | undefined;
        readonly retryable?: boolean | undefined;
      },
    ) => Effect.Effect<FactoryStageRunRow, FactoryStoreError>;
    readonly decideTransition: (input: {
      readonly runId: string;
      readonly stageRunId: number;
      readonly to: string;
      readonly whenText: string | null;
      readonly decidedBy: string;
      readonly rationale: string | null;
    }) => Effect.Effect<void, FactoryStoreError>;
    readonly writeArtifact: (input: {
      readonly runId: string;
      readonly stageRunId?: number | undefined;
      readonly kind: string;
      readonly name: string;
      readonly content: string;
      readonly summary?: string | undefined;
      readonly actor?: string | undefined;
    }) => Effect.Effect<FactoryArtifactRow, FactoryStoreError>;
    readonly readArtifact: (
      artifactId: string,
    ) => Effect.Effect<
      { readonly row: FactoryArtifactRow; readonly content: string | null } | null,
      FactoryStoreError
    >;
    readonly openGate: (input: {
      readonly runId: string;
      readonly stageRunId: number;
      readonly name: string;
      readonly prompt: string;
      readonly expectedOutputs: string;
      readonly whenText: string | null;
      readonly materialArtifactId?: string | undefined;
    }) => Effect.Effect<FactoryGateRow, FactoryStoreError>;
    readonly answerGate: (input: {
      readonly gateId: number;
      readonly decision: string;
      readonly feedback?: string | undefined;
      readonly decidedBy: string;
    }) => Effect.Effect<FactoryGateRow, FactoryStoreError>;
    readonly getGate: (gateId: number) => Effect.Effect<FactoryGateRow | null, FactoryStoreError>;
    readonly listOpenGates: Effect.Effect<
      ReadonlyArray<FactoryGateRow & { readonly stage_name: string }>,
      FactoryStoreError
    >;
    readonly upsertWorkerSession: (input: {
      readonly runId: string;
      readonly worker: string;
      readonly threadId: string;
    }) => Effect.Effect<void, FactoryStoreError>;
    readonly getWorkerSession: (
      runId: string,
      worker: string,
    ) => Effect.Effect<string | null, FactoryStoreError>;
    readonly recordScore: (input: {
      readonly runId: string;
      readonly stageRunId?: number | undefined;
      readonly scorerName: string;
      readonly status: "in_flight" | "scored" | "failed";
      readonly classification?: string | undefined;
      readonly score?: number | undefined;
      readonly passingScore?: number | undefined;
      readonly reason?: string | undefined;
      readonly judgeThreadId?: string | undefined;
    }) => Effect.Effect<void, FactoryStoreError>;
    readonly activity: (input: {
      readonly runId: string;
      readonly stageRunId?: number | undefined;
      readonly message: string;
      readonly actor?: string | undefined;
    }) => Effect.Effect<void, FactoryStoreError>;
    readonly getRunView: (
      runId: string,
    ) => Effect.Effect<FactoryRunViewRows | null, FactoryStoreError>;
    /** Stage runs a previous process left dispatching or running, and the runs still in flight. */
    readonly recoveryScan: Effect.Effect<
      {
        readonly interruptedStages: ReadonlyArray<FactoryStageRunRow>;
        readonly activeRuns: ReadonlyArray<FactoryRunRow>;
      },
      FactoryStoreError
    >;
  }
>()("t3/factory/FactoryStore") {}

const isTransitionError = Schema.is(FactoryTransitionError);
const isNotFoundError = Schema.is(FactoryNotFoundError);
const isPersistenceError = Schema.is(PersistenceSqlError);

const jsonText = (value: Schema.Json): string => JSON.stringify(value);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const changes = yield* PubSub.unbounded<string>();

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const commit = <A, E>(runId: string | null, operation: string, effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(
      Effect.mapError((cause): FactoryStoreError =>
        isTransitionError(cause) || isNotFoundError(cause) || isPersistenceError(cause)
          ? (cause as FactoryStoreError)
          : toPersistenceSqlError(operation)(cause),
      ),
      Effect.tap(() => (runId === null ? Effect.void : PubSub.publish(changes, runId))),
    );

  const read = <A, E>(operation: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.mapError((cause): FactoryStoreError =>
        isTransitionError(cause) || isNotFoundError(cause) || isPersistenceError(cause)
          ? (cause as FactoryStoreError)
          : toPersistenceSqlError(operation)(cause),
      ),
    );

  const appendEvent = Effect.fnUntraced(function* (input: {
    readonly runId: string | null;
    readonly type: string;
    readonly actor: string;
    readonly stageRunId?: number | undefined;
    readonly payload: Readonly<Record<string, Schema.Json>>;
  }) {
    let runSeq: number | null = null;
    if (input.runId !== null) {
      const rows = yield* sql<{ readonly m: number | bigint }>`
        SELECT COALESCE(MAX(run_seq), 0) AS m FROM factory_events WHERE run_id = ${input.runId}
      `;
      runSeq = Number(rows[0]?.m ?? 0) + 1;
    }
    const at = yield* nowIso;
    yield* sql`
      INSERT INTO factory_events (run_id, run_seq, type, actor, stage_run_id, payload_json, created_at)
      VALUES (${input.runId}, ${runSeq}, ${input.type}, ${input.actor}, ${input.stageRunId ?? null}, ${jsonText(input.payload)}, ${at})
    `;
  });

  const getRunRow = Effect.fnUntraced(function* (runId: string) {
    const rows = yield* sql<FactoryRunRow>`SELECT * FROM factory_runs WHERE run_id = ${runId}`;
    return rows[0] ?? null;
  });

  const getStageRunRow = Effect.fnUntraced(function* (id: number) {
    const rows = yield* sql<FactoryStageRunRow>`SELECT * FROM factory_stage_runs WHERE id = ${id}`;
    return rows[0] ?? null;
  });

  const registerVersion: FactoryStore["Service"]["registerVersion"] = Effect.fn(
    "FactoryStore.registerVersion",
  )(function* (input) {
    return yield* commit(
      "factories",
      "factoryRegisterVersion",
      Effect.gen(function* () {
        const existing = yield* sql<{
          readonly id: number | bigint;
          readonly source_generation: number | bigint;
        }>`
            SELECT id, source_generation FROM factory_versions
            WHERE factory_id = ${input.factoryId} AND content_hash = ${input.hash}
          `;
        if (existing[0]) {
          return {
            versionId: Number(existing[0].id),
            generation: Number(existing[0].source_generation),
            created: false,
          };
        }
        const generations = yield* sql<{ readonly m: number | bigint }>`
            SELECT COALESCE(MAX(source_generation), 0) AS m FROM factory_versions WHERE factory_id = ${input.factoryId}
          `;
        const generation = Number(generations[0]?.m ?? 0) + 1;
        const at = yield* nowIso;
        const inserted = yield* sql<{ readonly id: number | bigint }>`
            INSERT INTO factory_versions (factory_id, content_hash, source_generation, definition_json, plan_summary, diagnostics, created_by, created_at)
            VALUES (${input.factoryId}, ${input.hash}, ${generation}, ${input.definitionJson}, ${input.planSummary ?? null}, ${input.diagnostics ?? null}, ${input.createdBy}, ${at})
            RETURNING id
          `;
        const versionId = Number(inserted[0]?.id ?? 0);
        yield* appendEvent({
          runId: null,
          type: "factory.version_saved",
          actor: input.createdBy,
          payload: { factoryId: input.factoryId, versionId, hash: input.hash, generation },
        });
        return { versionId, generation, created: true };
      }),
    );
  });

  const createRun: FactoryStore["Service"]["createRun"] = Effect.fn("FactoryStore.createRun")(
    function* (input) {
      const runId = `frun_${yield* randomUuidV4}`;
      const title = input.goal.trim().split("\n")[0]?.slice(0, 90) || "Factory run";
      return yield* commit(
        runId,
        "factoryCreateRun",
        Effect.gen(function* () {
          const at = yield* nowIso;
          yield* sql`
          INSERT INTO factory_runs (run_id, factory_id, factory_version_id, project_id, project_title, project_path, goal, title, source, status, plan_json, created_at, updated_at)
          VALUES (${runId}, ${input.factoryId}, ${input.factoryVersionId}, ${input.projectId ?? null}, ${input.projectTitle ?? null}, ${input.projectPath ?? null}, ${input.goal}, ${title}, ${input.source}, 'draft', ${input.planJson}, ${at}, ${at})
        `;
          yield* appendEvent({
            runId,
            type: "run.created",
            actor: input.source,
            payload: {
              factoryId: input.factoryId,
              factoryVersionId: input.factoryVersionId,
              title,
            },
          });
          const row = yield* getRunRow(runId);
          if (!row) return yield* new FactoryNotFoundError({ what: "run", id: runId });
          return row;
        }),
      );
    },
  );

  const transitionRun: FactoryStore["Service"]["transitionRun"] = Effect.fn(
    "FactoryStore.transitionRun",
  )(function* (runId, to, options) {
    return yield* commit(
      runId,
      "factoryTransitionRun",
      Effect.gen(function* () {
        const run = yield* getRunRow(runId);
        if (!run) return yield* new FactoryNotFoundError({ what: "run", id: runId });
        const allowed = RUN_TRANSITIONS[run.status];
        if (!allowed.includes(to)) {
          return yield* new FactoryTransitionError({ kind: "run", from: run.status, to });
        }
        const at = yield* nowIso;
        const startedAt = to === "running" && run.started_at === null ? at : run.started_at;
        const endedAt =
          to === "succeeded" || to === "failed" || to === "cancelled" ? at : run.ended_at;
        const statusMessage =
          options?.statusMessage === undefined ? run.status_message : options.statusMessage;
        yield* sql`
            UPDATE factory_runs
            SET status = ${to}, status_message = ${statusMessage}, started_at = ${startedAt}, ended_at = ${endedAt}, updated_at = ${at}
            WHERE run_id = ${runId}
          `;
        yield* appendEvent({
          runId,
          type: to === "running" && run.status === "queued" ? "run.started" : `run.${to}`,
          actor: options?.actor ?? "system",
          payload: { from: run.status, to },
        });
        const next = yield* getRunRow(runId);
        if (!next) return yield* new FactoryNotFoundError({ what: "run", id: runId });
        return next;
      }),
    );
  });

  const beginStage: FactoryStore["Service"]["beginStage"] = Effect.fn("FactoryStore.beginStage")(
    function* (input) {
      return yield* commit(
        input.runId,
        "factoryBeginStage",
        Effect.gen(function* () {
          const prior = yield* sql<{ readonly c: number | bigint }>`
          SELECT COUNT(*) AS c FROM factory_stage_runs WHERE run_id = ${input.runId} AND stage_name = ${input.stage}
        `;
          const at = yield* nowIso;
          const inserted = yield* sql<{ readonly id: number | bigint }>`
          INSERT INTO factory_stage_runs (run_id, stage_name, worker_name, attempt, status, binding_json, input_artifact_ids, created_at, updated_at)
          VALUES (${input.runId}, ${input.stage}, ${input.worker}, ${Number(prior[0]?.c ?? 0) + 1}, 'ready', ${input.bindingJson}, ${jsonText([...input.inputArtifactIds])}, ${at}, ${at})
          RETURNING id
        `;
          const id = Number(inserted[0]?.id ?? 0);
          yield* sql`
          UPDATE factory_runs SET current_stage = ${input.stage}, step_count = step_count + 1, updated_at = ${at}
          WHERE run_id = ${input.runId}
        `;
          yield* appendEvent({
            runId: input.runId,
            type: "stage.ready",
            actor: "system",
            stageRunId: id,
            payload: {
              stage: input.stage,
              worker: input.worker,
              attempt: Number(prior[0]?.c ?? 0) + 1,
            },
          });
          const row = yield* getStageRunRow(id);
          if (!row) return yield* new FactoryNotFoundError({ what: "stage run", id: String(id) });
          return row;
        }),
      );
    },
  );

  const transitionStage: FactoryStore["Service"]["transitionStage"] = Effect.fn(
    "FactoryStore.transitionStage",
  )(function* (id, to, fields) {
    const known = yield* read("factoryGetStageRun", getStageRunRow(id));
    if (!known) return yield* new FactoryNotFoundError({ what: "stage run", id: String(id) });
    return yield* commit(
      known.run_id,
      "factoryTransitionStage",
      Effect.gen(function* () {
        const current = yield* getStageRunRow(id);
        if (!current) return yield* new FactoryNotFoundError({ what: "stage run", id: String(id) });
        const allowed = STAGE_TRANSITIONS[current.status];
        if (!allowed.includes(to)) {
          return yield* new FactoryTransitionError({ kind: "stage", from: current.status, to });
        }
        const at = yield* nowIso;
        const startedAt =
          (to === "dispatching" || to === "running") && current.started_at === null
            ? at
            : current.started_at;
        const endedAt =
          to === "succeeded" || to === "failed" || to === "skipped" || to === "cancelled"
            ? at
            : current.ended_at;
        yield* sql`
            UPDATE factory_stage_runs SET
              status = ${to},
              dispatch_key = ${fields?.dispatchKey === undefined ? current.dispatch_key : fields.dispatchKey},
              thread_id = ${fields?.threadId === undefined ? current.thread_id : fields.threadId},
              turn_id = ${fields?.turnId === undefined ? current.turn_id : fields.turnId},
              output_artifact_id = ${fields?.outputArtifactId === undefined ? current.output_artifact_id : fields.outputArtifactId},
              status_message = ${fields?.statusMessage === undefined ? current.status_message : fields.statusMessage},
              error_code = ${fields?.errorCode === undefined ? current.error_code : fields.errorCode},
              retryable = ${fields?.retryable === undefined ? current.retryable : fields.retryable ? 1 : 0},
              started_at = ${startedAt}, ended_at = ${endedAt}, updated_at = ${at}
            WHERE id = ${id}
          `;
        yield* appendEvent({
          runId: current.run_id,
          type: `stage.${to}`,
          actor: "system",
          stageRunId: id,
          payload: {
            stage: current.stage_name,
            worker: current.worker_name,
            from: current.status,
            to,
          },
        });
        const next = yield* getStageRunRow(id);
        if (!next) return yield* new FactoryNotFoundError({ what: "stage run", id: String(id) });
        return next;
      }),
    );
  });

  return FactoryStore.of({
    changes,
    registerVersion,
    currentGeneration: Effect.fn("FactoryStore.currentGeneration")(function* (factoryId: string) {
      return yield* read(
        "factoryCurrentGeneration",
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly m: number | bigint }>`
            SELECT COALESCE(MAX(source_generation), 0) AS m FROM factory_versions WHERE factory_id = ${factoryId}
          `;
          return Number(rows[0]?.m ?? 0);
        }),
      );
    }),
    createRun,
    getRun: Effect.fn("FactoryStore.getRun")((runId: string) =>
      read("factoryGetRun", getRunRow(runId)),
    ),
    listRuns: Effect.fn("FactoryStore.listRuns")(function* (limit: number) {
      return yield* read(
        "factoryListRuns",
        sql<FactoryRunRow>`SELECT * FROM factory_runs ORDER BY created_at DESC LIMIT ${limit}`,
      );
    }),
    transitionRun,
    beginStage,
    getStageRun: Effect.fn("FactoryStore.getStageRun")((id: number) =>
      read("factoryGetStageRun", getStageRunRow(id)),
    ),
    transitionStage,
    decideTransition: Effect.fn("FactoryStore.decideTransition")(function* (input) {
      yield* commit(
        input.runId,
        "factoryDecideTransition",
        Effect.gen(function* () {
          const current = yield* getStageRunRow(input.stageRunId);
          if (!current) {
            return yield* new FactoryNotFoundError({
              what: "stage run",
              id: String(input.stageRunId),
            });
          }
          if (!STAGE_TRANSITIONS[current.status].includes("routed")) {
            return yield* new FactoryTransitionError({
              kind: "stage",
              from: current.status,
              to: "routed",
            });
          }
          const at = yield* nowIso;
          yield* sql`
            INSERT INTO factory_transitions (run_id, from_stage_run_id, from_stage, to_stage, when_text, decided_by, rationale, created_at)
            VALUES (${input.runId}, ${input.stageRunId}, ${current.stage_name}, ${input.to}, ${input.whenText}, ${input.decidedBy}, ${input.rationale}, ${at})
          `;
          yield* sql`
            UPDATE factory_stage_runs
            SET status = 'routed', route_to = ${input.to}, route_when = ${input.whenText}, route_decided_by = ${input.decidedBy}, route_rationale = ${input.rationale}, updated_at = ${at}
            WHERE id = ${input.stageRunId}
          `;
          yield* appendEvent({
            runId: input.runId,
            type: "transition.decided",
            actor: input.decidedBy,
            stageRunId: input.stageRunId,
            payload: {
              from: current.stage_name,
              to: input.to,
              when: input.whenText,
              rationale: input.rationale,
            },
          });
        }),
      );
    }),
    writeArtifact: Effect.fn("FactoryStore.writeArtifact")(function* (input) {
      const artifactId = `fa_${yield* randomUuidV4}`;
      const safeName = input.name.replaceAll(/[^a-zA-Z0-9._-]/g, "-");
      const relPath = `${input.runId}/${artifactId}-${safeName}`;
      const abs = path.join(config.factoryArtifactsDir, relPath);
      yield* fs
        .makeDirectory(path.dirname(abs), { recursive: true })
        .pipe(Effect.mapError(toPersistenceSqlError("factoryWriteArtifactDir")));
      const tmp = `${abs}.tmp`;
      yield* fs
        .writeFileString(tmp, input.content)
        .pipe(Effect.mapError(toPersistenceSqlError("factoryWriteArtifactFile")));
      yield* fs
        .rename(tmp, abs)
        .pipe(Effect.mapError(toPersistenceSqlError("factoryWriteArtifactRename")));
      const hash = NodeCrypto.createHash("sha256").update(input.content).digest("hex");
      const bytes = Buffer.byteLength(input.content, "utf8");
      return yield* commit(
        input.runId,
        "factoryWriteArtifact",
        Effect.gen(function* () {
          const at = yield* nowIso;
          yield* sql`
            INSERT INTO factory_artifacts (artifact_id, run_id, stage_run_id, kind, name, rel_path, content_hash, bytes, summary, created_at)
            VALUES (${artifactId}, ${input.runId}, ${input.stageRunId ?? null}, ${input.kind}, ${input.name}, ${relPath}, ${hash}, ${bytes}, ${input.summary ?? null}, ${at})
          `;
          yield* appendEvent({
            runId: input.runId,
            type: "artifact.written",
            actor: input.actor ?? "system",
            stageRunId: input.stageRunId,
            payload: { artifactId, kind: input.kind, name: input.name, bytes },
          });
          const rows = yield* sql<FactoryArtifactRow>`
            SELECT * FROM factory_artifacts WHERE artifact_id = ${artifactId}
          `;
          const row = rows[0];
          if (!row) return yield* new FactoryNotFoundError({ what: "artifact", id: artifactId });
          return row;
        }),
      );
    }),
    readArtifact: Effect.fn("FactoryStore.readArtifact")(function* (artifactId: string) {
      const rows = yield* read(
        "factoryReadArtifact",
        sql<FactoryArtifactRow>`SELECT * FROM factory_artifacts WHERE artifact_id = ${artifactId}`,
      );
      const row = rows[0];
      if (!row) return null;
      const abs = path.join(config.factoryArtifactsDir, row.rel_path);
      const content = yield* fs.readFileString(abs).pipe(Effect.orElseSucceed(() => null));
      return { row, content };
    }),
    openGate: Effect.fn("FactoryStore.openGate")(function* (input) {
      return yield* commit(
        input.runId,
        "factoryOpenGate",
        Effect.gen(function* () {
          const current = yield* getStageRunRow(input.stageRunId);
          if (!current) {
            return yield* new FactoryNotFoundError({
              what: "stage run",
              id: String(input.stageRunId),
            });
          }
          if (!STAGE_TRANSITIONS[current.status].includes("waiting_gate")) {
            return yield* new FactoryTransitionError({
              kind: "stage",
              from: current.status,
              to: "waiting_gate",
            });
          }
          const run = yield* getRunRow(input.runId);
          if (!run) return yield* new FactoryNotFoundError({ what: "run", id: input.runId });
          if (!RUN_TRANSITIONS[run.status].includes("waiting_gate")) {
            return yield* new FactoryTransitionError({
              kind: "run",
              from: run.status,
              to: "waiting_gate",
            });
          }
          const at = yield* nowIso;
          const inserted = yield* sql<{ readonly id: number | bigint }>`
            INSERT INTO factory_gates (run_id, stage_run_id, gate_name, prompt, expected_outputs, when_text, status, material_artifact_id, created_at)
            VALUES (${input.runId}, ${input.stageRunId}, ${input.name}, ${input.prompt}, ${input.expectedOutputs}, ${input.whenText}, 'open', ${input.materialArtifactId ?? null}, ${at})
            RETURNING id
          `;
          const gateId = Number(inserted[0]?.id ?? 0);
          yield* sql`UPDATE factory_stage_runs SET status = 'waiting_gate', updated_at = ${at} WHERE id = ${input.stageRunId}`;
          yield* sql`UPDATE factory_runs SET status = 'waiting_gate', updated_at = ${at} WHERE run_id = ${input.runId}`;
          yield* appendEvent({
            runId: input.runId,
            type: "gate.opened",
            actor: "system",
            stageRunId: input.stageRunId,
            payload: {
              gateId,
              gate: input.name,
              prompt: input.prompt,
              expectedOutputs: input.expectedOutputs,
            },
          });
          const rows = yield* sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE id = ${gateId}`;
          const gate = rows[0];
          if (!gate) return yield* new FactoryNotFoundError({ what: "gate", id: String(gateId) });
          return gate;
        }),
      );
    }),
    answerGate: Effect.fn("FactoryStore.answerGate")(function* (input) {
      const known = yield* read(
        "factoryGetGate",
        sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE id = ${input.gateId}`,
      );
      const knownGate = known[0];
      if (!knownGate)
        return yield* new FactoryNotFoundError({ what: "gate", id: String(input.gateId) });
      return yield* commit(
        knownGate.run_id,
        "factoryAnswerGate",
        Effect.gen(function* () {
          const rows =
            yield* sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE id = ${input.gateId}`;
          const gate = rows[0];
          if (!gate)
            return yield* new FactoryNotFoundError({ what: "gate", id: String(input.gateId) });
          if (gate.status !== "open") {
            return yield* new FactoryTransitionError({
              kind: "gate",
              from: gate.status,
              to: "answered",
            });
          }
          const at = yield* nowIso;
          yield* sql`
            UPDATE factory_gates
            SET status = 'answered', decision = ${input.decision}, feedback = ${input.feedback ?? null}, decided_by = ${input.decidedBy}, decided_at = ${at}
            WHERE id = ${input.gateId}
          `;
          yield* appendEvent({
            runId: gate.run_id,
            type: "gate.answered",
            actor: input.decidedBy,
            stageRunId: Number(gate.stage_run_id),
            payload: {
              gateId: input.gateId,
              gate: gate.gate_name,
              decision: input.decision,
              feedback: input.feedback ?? null,
            },
          });
          const next =
            yield* sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE id = ${input.gateId}`;
          const answered = next[0];
          if (!answered)
            return yield* new FactoryNotFoundError({ what: "gate", id: String(input.gateId) });
          return answered;
        }),
      );
    }),
    getGate: Effect.fn("FactoryStore.getGate")(function* (gateId: number) {
      const rows = yield* read(
        "factoryGetGate",
        sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE id = ${gateId}`,
      );
      return rows[0] ?? null;
    }),
    listOpenGates: read(
      "factoryListOpenGates",
      sql<FactoryGateRow & { readonly stage_name: string }>`
        SELECT g.*, s.stage_name AS stage_name
        FROM factory_gates g JOIN factory_stage_runs s ON s.id = g.stage_run_id
        WHERE g.status = 'open' ORDER BY g.created_at
      `,
    ),
    upsertWorkerSession: Effect.fn("FactoryStore.upsertWorkerSession")(function* (input) {
      yield* commit(
        input.runId,
        "factoryUpsertWorkerSession",
        Effect.gen(function* () {
          const at = yield* nowIso;
          yield* sql`
            INSERT INTO factory_worker_sessions (run_id, worker_name, thread_id, created_at, last_used_at)
            VALUES (${input.runId}, ${input.worker}, ${input.threadId}, ${at}, ${at})
            ON CONFLICT (run_id, worker_name) DO UPDATE SET thread_id = excluded.thread_id, last_used_at = excluded.last_used_at
          `;
        }),
      );
    }),
    getWorkerSession: Effect.fn("FactoryStore.getWorkerSession")(function* (
      runId: string,
      worker: string,
    ) {
      const rows = yield* read(
        "factoryGetWorkerSession",
        sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM factory_worker_sessions WHERE run_id = ${runId} AND worker_name = ${worker}
        `,
      );
      return rows[0]?.thread_id ?? null;
    }),
    recordScore: Effect.fn("FactoryStore.recordScore")(function* (input) {
      yield* commit(
        input.runId,
        "factoryRecordScore",
        Effect.gen(function* () {
          const at = yield* nowIso;
          const outcome =
            input.status === "scored" &&
            input.score !== undefined &&
            input.passingScore !== undefined
              ? input.score >= input.passingScore
                ? "pass"
                : "fail"
              : null;
          // A settled score closes the in-flight row opened when judging started,
          // so one grading is one row, not an orphan next to its verdict.
          const settled =
            input.status === "in_flight"
              ? []
              : yield* sql<{ readonly id: number }>`
                  UPDATE factory_scores
                  SET status = ${input.status}, classification = ${input.classification ?? null}, score = ${input.score ?? null}, passing_score = ${input.passingScore ?? null}, outcome = ${outcome}, reason = ${input.reason ?? null}, judge_thread_id = ${input.judgeThreadId ?? null}, scored_at = ${input.status === "scored" ? at : null}
                  WHERE run_id = ${input.runId} AND stage_run_id IS ${input.stageRunId ?? null} AND scorer_name = ${input.scorerName} AND status = 'in_flight'
                  RETURNING id
                `;
          if (settled.length === 0) {
            yield* sql`
              INSERT INTO factory_scores (run_id, stage_run_id, scorer_name, status, classification, score, passing_score, outcome, reason, judge_thread_id, created_at, scored_at)
              VALUES (${input.runId}, ${input.stageRunId ?? null}, ${input.scorerName}, ${input.status}, ${input.classification ?? null}, ${input.score ?? null}, ${input.passingScore ?? null}, ${outcome}, ${input.reason ?? null}, ${input.judgeThreadId ?? null}, ${at}, ${input.status === "scored" ? at : null})
            `;
          }
          yield* appendEvent({
            runId: input.runId,
            type: "score.recorded",
            actor: "scorer",
            stageRunId: input.stageRunId,
            payload: {
              scorerName: input.scorerName,
              status: input.status,
              classification: input.classification ?? null,
              score: input.score ?? null,
              outcome,
            },
          });
        }),
      );
    }),
    activity: Effect.fn("FactoryStore.activity")(function* (input) {
      yield* commit(
        input.runId,
        "factoryActivity",
        appendEvent({
          runId: input.runId,
          type: "stage.activity",
          actor: input.actor ?? "system",
          stageRunId: input.stageRunId,
          payload: { message: input.message },
        }),
      );
    }),
    getRunView: Effect.fn("FactoryStore.getRunView")(function* (runId: string) {
      return yield* read(
        "factoryGetRunView",
        Effect.gen(function* () {
          const run = yield* getRunRow(runId);
          if (!run) return null;
          const stageRuns = yield* sql<FactoryStageRunRow>`
            SELECT * FROM factory_stage_runs WHERE run_id = ${runId} ORDER BY id
          `;
          const artifacts = yield* sql<FactoryArtifactRow>`
            SELECT * FROM factory_artifacts WHERE run_id = ${runId} ORDER BY created_at
          `;
          const transitions = yield* sql<FactoryRunViewRows["transitions"][number]>`
            SELECT from_stage, to_stage, when_text, decided_by, rationale, created_at
            FROM factory_transitions WHERE run_id = ${runId} ORDER BY id
          `;
          const gates =
            yield* sql<FactoryGateRow>`SELECT * FROM factory_gates WHERE run_id = ${runId} ORDER BY id`;
          const scores = yield* sql<FactoryRunViewRows["scores"][number]>`
            SELECT stage_run_id, scorer_name, status, classification, score, passing_score, outcome, reason
            FROM factory_scores WHERE run_id = ${runId} ORDER BY id
          `;
          const events = yield* sql<FactoryEventRow>`
            SELECT * FROM factory_events WHERE run_id = ${runId} ORDER BY run_seq
          `;
          return { run, stageRuns, artifacts, transitions, gates, scores, events };
        }),
      );
    }),
    recoveryScan: read(
      "factoryRecoveryScan",
      Effect.gen(function* () {
        const interruptedStages = yield* sql<FactoryStageRunRow>`
          SELECT * FROM factory_stage_runs WHERE status IN ('dispatching', 'running') ORDER BY id
        `;
        const activeRuns = yield* sql<FactoryRunRow>`
          SELECT * FROM factory_runs WHERE status IN ('queued', 'running', 'waiting_gate', 'blocked') ORDER BY created_at
        `;
        return { interruptedStages, activeRuns };
      }),
    ),
  });
});

export const layer = Layer.effect(FactoryStore, make);
