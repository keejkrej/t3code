import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import FactoryRunsMigration from "../persistence/Migrations/136_FactoryRuns.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import { driveFactoryRun } from "./FactoryExecutor.ts";
import * as FactoryStore from "./FactoryStore.ts";

const binding = (worker: string) => ({
  worker,
  role: "custom",
  instanceId: "fake",
  model: "fake-model",
  harness: null,
  runner: null,
});

const PLAN_JSON = JSON.stringify({
  name: "mini-factory",
  startTo: ["build"],
  stages: [
    {
      name: "build",
      worker: "builder",
      binding: binding("builder"),
      inputs: "The goal.",
      outputs: "A change and its test output.",
      prompt: "Build the thing.",
      gates: [],
      edges: [{ to: "check", when: null }],
    },
    {
      name: "check",
      worker: "checker",
      binding: binding("checker"),
      inputs: "The build report.",
      outputs: "A verdict.",
      prompt: "Check the thing.",
      gates: [
        { name: "signoff", prompt: "Ship it?", outputs: "'approved' or 'revise'", when: null },
      ],
      edges: [
        { to: "build", when: "The gate returned 'revise' with feedback." },
        { to: "end", when: "The gate returned 'approved'." },
      ],
    },
  ],
  workerPrompts: { builder: "You build.", checker: "You check." },
  scorers: [],
});

const withStore = <A, E>(use: Effect.Effect<A, E, FactoryStore.FactoryStore>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-factory-exec-" });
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

const fakeAgents = (starts: Ref.Ref<ReadonlyArray<string>>) =>
  WorkflowAgents.of({
    start: (input) =>
      Ref.update(starts, (seen) => [...seen, input.origin.step]).pipe(
        Effect.as({ threadId: `thread-${input.origin.step}`, turnId: "turn-1" }),
      ),
    result: (turn) =>
      Effect.succeed({
        ending: "completed" as const,
        detail: "",
        reply: `done ${turn.threadId}`,
        output:
          turn.threadId === "thread-build"
            ? {
                summary: "Built it.",
                artifact: "# Build\nChanged a file.",
                next: "check",
                rationale: "The only way on.",
              }
            : {
                summary: "Checked it.",
                artifact: "# Check\nAll good.",
                next: "end",
                rationale: "Clean.",
              },
      }),
    interrupt: () => Effect.succeed("ended" as const),
  });

it.effect("a run flows through its stages, waits at its gate, and finishes after approval", () =>
  withStore(
    Effect.gen(function* () {
      const store = yield* FactoryStore.FactoryStore;
      const starts = yield* Ref.make<ReadonlyArray<string>>([]);
      const agents = fakeAgents(starts);
      const version = yield* store.registerVersion({
        factoryId: "mini-factory",
        hash: "mini-1",
        definitionJson: "{}",
        createdBy: "test",
      });
      const run = yield* store.createRun({
        factoryId: "mini-factory",
        factoryVersionId: version.versionId,
        planJson: PLAN_JSON,
        goal: "Build the thing",
        source: "composer",
        projectPath: "C:\\demo",
      });
      yield* store.writeArtifact({
        runId: run.run_id,
        kind: "goal",
        name: "goal.md",
        content: "Build the thing",
      });
      yield* store.transitionRun(run.run_id, "queued");

      yield* driveFactoryRun({ store, agents }, run.run_id);
      const waiting = yield* store.getRunView(run.run_id);
      assert.equal(waiting?.run.status, "waiting_gate");
      assert.deepEqual([...(yield* Ref.get(starts))], ["build", "check"]);
      assert.deepEqual(
        waiting?.stageRuns.map((stageRun) => [stageRun.stage_name, stageRun.status]),
        [
          ["build", "routed"],
          ["check", "waiting_gate"],
        ],
      );
      const gate = waiting?.gates[0];
      assert.isDefined(gate);

      yield* store.answerGate({
        gateId: Number(gate?.id ?? 0),
        decision: "approved",
        decidedBy: "human",
      });
      yield* driveFactoryRun({ store, agents }, run.run_id);

      const done = yield* store.getRunView(run.run_id);
      assert.equal(done?.run.status, "succeeded");
      // The gate resume did not dispatch the checker a second time.
      assert.deepEqual([...(yield* Ref.get(starts))], ["build", "check"]);
      assert.deepEqual(
        done?.transitions.map((transition) => [transition.from_stage, transition.to_stage]),
        [
          ["build", "check"],
          ["check", "end"],
        ],
      );
      assert.deepEqual(
        done?.artifacts.map((artifact) => artifact.kind),
        ["goal", "stage-output", "stage-output"],
      );
      assert.equal(yield* store.getWorkerSession(run.run_id, "builder"), "thread-build");
    }),
  ),
);
