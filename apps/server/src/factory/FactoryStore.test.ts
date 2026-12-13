import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import FactoryRunsMigration from "../persistence/Migrations/136_FactoryRuns.ts";
import * as FactoryStore from "./FactoryStore.ts";

const withStore = <A, E>(use: Effect.Effect<A, E, FactoryStore.FactoryStore>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-factory-store-" });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    const migrated = Layer.effectDiscard(FactoryRunsMigration);
    return yield* Effect.provide(
      use,
      FactoryStore.layer.pipe(
        Layer.provideMerge(Layer.merge(migrated, ServerConfig.layerTest(process.cwd(), directory))),
        Layer.provideMerge(database),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const versionAndRun = Effect.gen(function* () {
  const store = yield* FactoryStore.FactoryStore;
  const version = yield* store.registerVersion({
    factoryId: "default-factory",
    hash: "hash-1",
    definitionJson: "{}",
    createdBy: "test",
  });
  const run = yield* store.createRun({
    factoryId: "default-factory",
    factoryVersionId: version.versionId,
    planJson: "{}",
    goal: "Add a health endpoint",
    source: "composer",
  });
  return { store, version, run };
});

it.effect("a definition version is minted once per content hash", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* FactoryStore.FactoryStore;
      const first = yield* store.registerVersion({
        factoryId: "f",
        hash: "h1",
        definitionJson: "{}",
        createdBy: "test",
      });
      const again = yield* store.registerVersion({
        factoryId: "f",
        hash: "h1",
        definitionJson: "{}",
        createdBy: "test",
      });
      const next = yield* store.registerVersion({
        factoryId: "f",
        hash: "h2",
        definitionJson: "{}",
        createdBy: "test",
      });
      assert.deepEqual([first.created, first.generation], [true, 1]);
      assert.deepEqual(
        [again.created, again.generation, again.versionId],
        [false, 1, first.versionId],
      );
      assert.deepEqual([next.created, next.generation], [true, 2]);
      assert.equal(yield* store.currentGeneration("f"), 2);
    }),
  ),
);

it.effect("run and stage transitions are guarded, and recovery sees a running stage", () =>
  withStore(
    Effect.gen(function* () {
      const { store, run } = yield* versionAndRun;
      assert.equal(run.status, "draft");

      const illegal = yield* Effect.flip(store.transitionRun(run.run_id, "succeeded"));
      assert.equal(illegal._tag, "FactoryTransitionError");

      yield* store.transitionRun(run.run_id, "queued");
      yield* store.transitionRun(run.run_id, "running");
      const stage = yield* store.beginStage({
        runId: run.run_id,
        stage: "implement",
        worker: "implementer",
        bindingJson: "{}",
        inputArtifactIds: [],
      });
      const stageId = Number(stage.id);
      yield* store.transitionStage(stageId, "dispatching", { dispatchKey: "k1" });
      yield* store.transitionStage(stageId, "running", { threadId: "thread-1", turnId: "turn-1" });

      const scan = yield* store.recoveryScan;
      assert.deepEqual(
        scan.interruptedStages.map((interrupted) => interrupted.stage_name),
        ["implement"],
      );
      assert.deepEqual(
        scan.activeRuns.map((active) => active.run_id),
        [run.run_id],
      );

      const outOfOrder = yield* Effect.flip(store.transitionStage(stageId, "routed"));
      assert.equal(outOfOrder._tag, "FactoryTransitionError");

      yield* store.transitionStage(stageId, "succeeded");
      yield* store.decideTransition({
        runId: run.run_id,
        stageRunId: stageId,
        to: "verify",
        whenText: null,
        decidedBy: "system",
        rationale: null,
      });
      const view = yield* store.getRunView(run.run_id);
      assert.isNotNull(view);
      assert.deepEqual(
        view?.stageRuns.map((stageRun) => stageRun.status),
        ["routed"],
      );
      assert.deepEqual(
        view?.transitions.map((transition) => transition.to_stage),
        ["verify"],
      );
      assert.deepEqual(
        view?.events.map((event) => event.type),
        [
          "run.created",
          "run.queued",
          "run.started",
          "stage.ready",
          "stage.dispatching",
          "stage.running",
          "stage.succeeded",
          "transition.decided",
        ],
      );
    }),
  ),
);

it.effect("a gate waits the run, and artifacts round-trip through the state directory", () =>
  withStore(
    Effect.gen(function* () {
      const { store, run } = yield* versionAndRun;
      yield* store.transitionRun(run.run_id, "queued");
      yield* store.transitionRun(run.run_id, "running");
      const stage = yield* store.beginStage({
        runId: run.run_id,
        stage: "spec",
        worker: "spec-writer",
        bindingJson: "{}",
        inputArtifactIds: [],
      });
      const stageId = Number(stage.id);
      yield* store.transitionStage(stageId, "dispatching");
      yield* store.transitionStage(stageId, "running");
      const artifact = yield* store.writeArtifact({
        runId: run.run_id,
        stageRunId: stageId,
        kind: "spec",
        name: "spec.md",
        content: "# Spec\nAdd GET /health.\n",
      });
      const readBack = yield* store.readArtifact(artifact.artifact_id);
      assert.equal(readBack?.content, "# Spec\nAdd GET /health.\n");

      const gate = yield* store.openGate({
        runId: run.run_id,
        stageRunId: stageId,
        name: "spec_signoff",
        prompt: "Approve the spec?",
        expectedOutputs: "'approved' or 'revise'",
        whenText: null,
        materialArtifactId: artifact.artifact_id,
      });
      const waiting = yield* store.getRun(run.run_id);
      assert.equal(waiting?.status, "waiting_gate");
      assert.equal((yield* store.listOpenGates).length, 1);

      const answered = yield* store.answerGate({
        gateId: Number(gate.id),
        decision: "approved",
        decidedBy: "human",
      });
      assert.equal(answered.status, "answered");
      const secondAnswer = yield* Effect.flip(
        store.answerGate({ gateId: Number(gate.id), decision: "revise", decidedBy: "human" }),
      );
      assert.equal(secondAnswer._tag, "FactoryTransitionError");
    }),
  ),
);
