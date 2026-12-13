// Drives one factory run through its pinned blueprint. Each stage is one
// WorkflowAgents turn; the factory's own rows decide what happens next, and
// the dispatch key recorded before each call makes a replayed dispatch the
// same turn instead of a second one.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as FactoryStore from "./FactoryStore.ts";

const MAX_STEPS = 25;
const MAX_STAGE_VISITS = 3;
const ARTIFACT_PROMPT_LIMIT = 8_000;

interface PinnedBinding {
  readonly worker: string;
  readonly role: string;
  readonly instanceId: string;
  readonly model: string | null;
  readonly options?:
    | ReadonlyArray<{ readonly id: string; readonly value: Schema.Json }>
    | undefined;
  readonly harness: string | null;
  readonly runner: string | null;
}

interface PinnedGate {
  readonly name: string;
  readonly prompt: string;
  readonly outputs: string;
  readonly when: string | null;
}

interface PinnedStage {
  readonly name: string;
  readonly worker: string;
  readonly binding: PinnedBinding | null;
  readonly inputs: string;
  readonly outputs: string;
  readonly prompt: string;
  readonly gates: ReadonlyArray<PinnedGate>;
  readonly edges: ReadonlyArray<{ readonly to: string; readonly when: string | null }>;
}

interface PinnedScorer {
  readonly name: string;
  readonly stages: ReadonlyArray<string> | null;
  readonly workers: ReadonlyArray<string> | null;
  readonly labels: ReadonlyArray<{ readonly value: string; readonly score: number }>;
  readonly passingScore: number;
  readonly rubric: string;
  readonly judge: { readonly instanceId: string; readonly model: string } | null;
}

interface PinnedPlan {
  readonly name: string;
  readonly startTo: ReadonlyArray<string>;
  readonly stages: ReadonlyArray<PinnedStage>;
  readonly workerPrompts: Readonly<Record<string, string>>;
  readonly scorers: ReadonlyArray<PinnedScorer>;
}

interface Envelope {
  readonly summary: string | null;
  readonly artifact: string | null;
  readonly next: string | null;
  readonly rationale: string | null;
  readonly blocked: string | null;
  readonly openGates: ReadonlyArray<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

const jsonText = (value: Schema.Json): string => JSON.stringify(value);

const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeStringArrayJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

const parsePlan = Effect.fnUntraced(function* (planJson: string) {
  const decoded = yield* decodeUnknownJson(planJson).pipe(Effect.orElseSucceed(() => null));
  if (!isRecord(decoded) || !Array.isArray(decoded.stages) || !Array.isArray(decoded.startTo)) {
    return null;
  }
  return decoded as unknown as PinnedPlan;
});

const parseEnvelope = (output: Schema.Json | undefined): Envelope | null => {
  if (!isRecord(output)) return null;
  return {
    summary: asString(output.summary),
    artifact: asString(output.artifact),
    next: asString(output.next),
    rationale: asString(output.rationale),
    blocked: asString(output.blocked),
    openGates: Array.isArray(output.openGates)
      ? output.openGates.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
};

const envelopeSchema = (targets: ReadonlyArray<string>): Record<string, Schema.Json> => ({
  type: "object",
  properties: {
    summary: {
      type: "string",
      description: "One short paragraph: what this station did and found.",
    },
    artifact: {
      type: "string",
      description:
        "The full station report in Markdown. The next station reads this, not your chat.",
    },
    next: {
      type: "string",
      enum: [...targets],
      description:
        "Exactly one next station name, chosen by matching the transition conditions to your result.",
    },
    rationale: {
      type: "string",
      description: "Why that next station, in one sentence, against the matched condition.",
    },
    blocked: {
      type: "string",
      description: "Set only when a person must decide something before any station can continue.",
    },
    openGates: {
      type: "array",
      items: { type: "string" },
      description: "Names of this stage's conditional gates whose condition holds.",
    },
  },
  required: ["summary", "next"],
});

const truncate = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n\n[truncated for the next station's prompt]`;

export interface FactoryDriveDeps {
  readonly store: FactoryStore.FactoryStore["Service"];
  readonly agents: WorkflowAgents["Service"];
}

export const driveFactoryRun = Effect.fn("FactoryExecutor.drive")(function* (
  { store, agents }: FactoryDriveDeps,
  runId: string,
) {
  const initial = yield* store.getRun(runId);
  if (!initial) return;
  if (
    initial.status === "draft" ||
    initial.status === "succeeded" ||
    initial.status === "failed" ||
    initial.status === "cancelled"
  ) {
    return;
  }
  if (initial.status === "blocked") return;
  if (initial.status === "queued") yield* store.transitionRun(runId, "running");

  const plan = yield* parsePlan(initial.plan_json);
  if (!plan) {
    yield* store
      .transitionRun(runId, "failed", {
        statusMessage: "The run's pinned plan could not be read.",
      })
      .pipe(Effect.ignore);
    return;
  }
  const stageByName = new Map(plan.stages.map((stage) => [stage.name, stage]));

  const failStageAndRun = Effect.fn("FactoryExecutor.failStageAndRun")(function* (
    stageRunId: number,
    code: string,
    message: string,
    retryable: boolean,
  ) {
    const current = yield* store.getStageRun(stageRunId);
    if (
      current &&
      (current.status === "dispatching" ||
        current.status === "running" ||
        current.status === "ready")
    ) {
      if (current.status === "ready") yield* store.transitionStage(stageRunId, "dispatching");
      yield* store.transitionStage(stageRunId, "failed", {
        errorCode: code,
        statusMessage: message,
        retryable,
      });
    }
    yield* store.transitionRun(runId, "failed", { statusMessage: message }).pipe(Effect.ignore);
  });

  const routeFrom = Effect.fnUntraced(function* (
    stageRun: FactoryStore.FactoryStageRunRow,
    stage: PinnedStage,
    envelope: Envelope | null,
    replyText: string,
    gateDecision: string | null,
  ) {
    const edges = stage.edges;
    let picked: { to: string; when: string | null } | null = null;
    let decidedBy = "system";
    let rationale: string | null = null;
    if (envelope?.next && edges.some((edge) => edge.to === envelope.next)) {
      picked = edges.find((edge) => edge.to === envelope.next) ?? null;
      decidedBy = `worker:${stage.worker}`;
      rationale = envelope.rationale ?? envelope.summary;
    } else if (gateDecision) {
      const word = gateDecision.trim().toLowerCase();
      picked =
        edges.find((edge) => edge.when?.toLowerCase().includes(word)) ??
        (word.startsWith("revise")
          ? (edges.find((edge) => edge.to === stage.name) ?? edges[0] ?? null)
          : (edges.find((edge) => edge.to !== stage.name) ?? edges[0] ?? null));
      decidedBy = "gate";
      rationale = `Gate answered '${gateDecision}'.`;
    } else if (edges.length > 1 && replyText) {
      let bestIndex = -1;
      for (const edge of edges) {
        const index = replyText.toLowerCase().lastIndexOf(edge.to.toLowerCase());
        if (index > bestIndex) {
          bestIndex = index;
          picked = edge;
        }
      }
      if (picked) {
        decidedBy = "reply-scan";
        rationale = "No structured envelope was submitted; the route was read from the reply text.";
      }
    }
    if (!picked && edges.length === 1) picked = edges[0] ?? null;
    if (!picked) {
      yield* store.activity({
        runId,
        stageRunId: Number(stageRun.id),
        message: `No route could be decided from stage '${stage.name}': the worker submitted no envelope naming a next station.`,
      });
      yield* store
        .transitionRun(runId, "blocked", {
          statusMessage: `Stage '${stage.name}' finished without naming a next station. Read its report, then resume the run.`,
        })
        .pipe(Effect.ignore);
      return false;
    }
    yield* store.decideTransition({
      runId,
      stageRunId: Number(stageRun.id),
      to: picked.to,
      whenText: picked.when,
      decidedBy,
      rationale,
    });
    return true;
  });

  const scoreStage = Effect.fnUntraced(function* (
    stageRun: FactoryStore.FactoryStageRunRow,
    stage: PinnedStage,
    artifactContent: string,
  ) {
    for (const scorer of plan.scorers) {
      const targeted =
        scorer.stages !== null
          ? scorer.stages.includes(stage.name)
          : scorer.workers !== null
            ? scorer.workers.includes(stage.worker)
            : true;
      if (!targeted || !scorer.judge || scorer.labels.length === 0) continue;
      const judge = scorer.judge;
      yield* store.recordScore({
        runId,
        stageRunId: Number(stageRun.id),
        scorerName: scorer.name,
        status: "in_flight",
        passingScore: scorer.passingScore,
      });
      const judged = yield* Effect.gen(function* () {
        const turn = yield* agents.start({
          key: `factory-score:${runId}:${stageRun.id}:${scorer.name}`,
          origin: { runId, workflow: initial.factory_id, step: `score:${stage.name}` },
          title: `Score ${stage.name}: ${initial.title}`,
          prompt: [
            `You are the scorer "${scorer.name}" grading a completed factory station.`,
            "",
            "## Rubric",
            scorer.rubric,
            "",
            "## Labels",
            ...scorer.labels.map((label) => `- ${label.value} (score ${label.score})`),
            "",
            "## The station's report",
            truncate(artifactContent, ARTIFACT_PROMPT_LIMIT),
            "",
            "Submit exactly one label as classification, with the evidence as reason.",
          ].join("\n"),
          outputSchema: {
            type: "object",
            properties: {
              classification: { type: "string", enum: scorer.labels.map((label) => label.value) },
              reason: { type: "string" },
            },
            required: ["classification", "reason"],
          },
          model: { instanceId: judge.instanceId, model: judge.model },
          project: initial.project_id ?? initial.project_path ?? undefined,
          environment: undefined,
          thread: undefined,
        });
        const result = yield* agents.result(turn, { quiet: Duration.seconds(60) });
        return { turn, result };
      }).pipe(Effect.option);
      const outcome = judged._tag === "Some" ? judged.value : null;
      const output = isRecord(outcome?.result.output) ? outcome.result.output : null;
      const classification = output ? asString(output.classification) : null;
      const label = classification
        ? scorer.labels.find((entry) => entry.value === classification)
        : undefined;
      yield* store.recordScore({
        runId,
        stageRunId: Number(stageRun.id),
        scorerName: scorer.name,
        status: label ? "scored" : "failed",
        classification: classification ?? undefined,
        score: label?.score,
        passingScore: scorer.passingScore,
        reason: output
          ? (asString(output.reason) ?? undefined)
          : outcome && outcome.result.ending !== "completed"
            ? outcome.result.detail || "The scorer returned no classification."
            : "The scorer returned no classification.",
        judgeThreadId: outcome?.turn.threadId,
      });
    }
  });

  // The drive loop. Each pass re-reads the run, so a gate answer or a cancel
  // from the service is picked up without shared in-memory state.
  while (true) {
    const run = yield* store.getRun(runId);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "cancelled" ||
      run.status === "blocked"
    ) {
      return;
    }
    const view = yield* store.getRunView(runId);
    if (!view) return;
    const stageRuns = view.stageRuns;
    const active = [...stageRuns]
      .reverse()
      .find((entry) =>
        ["ready", "dispatching", "running", "waiting_gate", "succeeded"].includes(entry.status),
      );

    if (active?.status === "waiting_gate") {
      const open = view.gates.find((gate) => gate.status === "open");
      if (open) return;
      const answered = [...view.gates]
        .reverse()
        .find(
          (gate) => gate.status === "answered" && Number(gate.stage_run_id) === Number(active.id),
        );
      const stage = stageByName.get(active.stage_name);
      if (!answered || !stage) return;
      // A revision answer travels back as an artifact the next visit reads.
      if (!answered.decision?.trim().toLowerCase().startsWith("approved")) {
        yield* store.writeArtifact({
          runId,
          stageRunId: Number(active.id),
          kind: "gate-feedback",
          name: `${answered.gate_name}-feedback.md`,
          content: `Gate '${answered.gate_name}' answered '${answered.decision}'.\n\n${answered.feedback ?? "(no feedback text)"}\n`,
          actor: "human",
        });
      } else {
        const openedNames = new Set(
          view.gates
            .filter((gate) => Number(gate.stage_run_id) === Number(active.id))
            .map((gate) => gate.gate_name),
        );
        const unopened = stage.gates.filter((gate) => !openedNames.has(gate.name));
        if (unopened.length > 0) {
          yield* store.activity({
            runId,
            stageRunId: Number(active.id),
            message: `Stage '${stage.name}' declares more gates (${unopened.map((gate) => gate.name).join(", ")}); this runtime opens one gate per stage visit.`,
          });
        }
      }
      yield* store.transitionRun(runId, "running").pipe(Effect.ignore);
      yield* store.transitionStage(Number(active.id), "succeeded");
      const routed = yield* routeFrom(active, stage, null, "", answered.decision);
      if (!routed) return;
      continue;
    }

    if (active?.status === "succeeded") {
      const stage = stageByName.get(active.stage_name);
      if (!stage) return;
      const output = active.output_artifact_id
        ? yield* store.readArtifact(active.output_artifact_id)
        : null;
      const routed = yield* routeFrom(active, stage, null, output?.content ?? "", null);
      if (!routed) return;
      continue;
    }

    let stageRun: FactoryStore.FactoryStageRunRow;
    let stage: PinnedStage;
    if (active) {
      stageRun = active;
      const found = stageByName.get(active.stage_name);
      if (!found) return;
      stage = found;
    } else {
      const lastTransition = view.transitions.at(-1);
      const nextName = stageRuns.length === 0 ? plan.startTo[0] : lastTransition?.to_stage;
      if (!nextName || nextName === "end") {
        yield* store.transitionRun(runId, "succeeded").pipe(Effect.ignore);
        return;
      }
      const found = stageByName.get(nextName);
      if (!found) {
        yield* store
          .transitionRun(runId, "failed", {
            statusMessage: `Blueprint stage '${nextName}' is not in the pinned plan.`,
          })
          .pipe(Effect.ignore);
        return;
      }
      stage = found;
      const visits = stageRuns.filter((entry) => entry.stage_name === nextName).length;
      if (Number(run.step_count) >= MAX_STEPS || visits >= MAX_STAGE_VISITS) {
        yield* store.activity({
          runId,
          message: `Guard tripped before stage '${nextName}': ${Number(run.step_count)} steps, ${visits} visits to this stage.`,
        });
        yield* store
          .transitionRun(runId, "failed", {
            statusMessage: "The run hit its step or loop guard and stopped instead of looping.",
          })
          .pipe(Effect.ignore);
        return;
      }
      const bindingJson = stage.binding ? jsonText(stage.binding as unknown as Schema.Json) : "{}";
      stageRun = yield* store.beginStage({
        runId,
        stage: stage.name,
        worker: stage.worker,
        bindingJson,
        inputArtifactIds: view.artifacts.map((artifact) => artifact.artifact_id),
      });
    }

    const stageRunId = Number(stageRun.id);
    const binding = stage.binding;
    if (!binding) {
      yield* failStageAndRun(
        stageRunId,
        "no-binding",
        `Stage '${stage.name}' has no resolved agent binding.`,
        false,
      );
      return;
    }

    if (stageRun.status === "ready") {
      stageRun = yield* store.transitionStage(stageRunId, "dispatching", {
        dispatchKey: `factory:${runId}:${stageRunId}`,
      });
    }

    const inputIds = yield* decodeStringArrayJson(stageRun.input_artifact_ids).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    const inputArtifacts = yield* Effect.forEach(
      inputIds,
      (artifactId) => store.readArtifact(artifactId),
      {
        concurrency: "unbounded",
      },
    );
    const promptParts: Array<string> = [
      `You are the '${stage.name}' station (worker: ${stage.worker}) of the factory "${plan.name}".`,
      "You were dispatched by the blueprint in factory.yaml. Do only this station's work; do not run later stations.",
      "",
      "## The goal given to the factory",
      run.goal,
      "",
      `## Target project`,
      run.project_path ?? run.project_title ?? run.project_id ?? "(the project this thread is in)",
      "",
      "## Your worker instructions",
      plan.workerPrompts[stage.worker] ?? "",
      "",
      "## This station",
      stage.prompt,
      "",
      "## Declared inputs",
      stage.inputs || "(none declared)",
      "",
      "## Reports from earlier stations",
    ];
    for (const entry of inputArtifacts) {
      if (!entry) continue;
      promptParts.push(
        `### ${entry.row.name} (${entry.row.kind})`,
        truncate(entry.content ?? "", ARTIFACT_PROMPT_LIMIT),
        "",
      );
    }
    promptParts.push(
      "## Declared outputs",
      stage.outputs || "(none declared)",
      "",
      "## Where the work can go next",
      ...stage.edges.map((edge) =>
        edge.when ? `- ${edge.to}: when ${edge.when}` : `- ${edge.to} (always)`,
      ),
      "",
      "Submit the structured result: `summary`, your full Markdown station report as `artifact`, the one `next` station whose condition matches, and `rationale`. Set `blocked` only when a person must decide before anyone can continue.",
    );

    const agentOptions = binding.options?.flatMap(
      (option): ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> =>
        typeof option.value === "string" || typeof option.value === "boolean"
          ? [{ id: option.id, value: option.value }]
          : [],
    );
    const existingThread = yield* store.getWorkerSession(runId, stage.worker);
    const started = yield* agents
      .start({
        key: stageRun.dispatch_key ?? `factory:${runId}:${stageRunId}`,
        origin: { runId, workflow: initial.factory_id, step: stage.name },
        title: `${stage.name}: ${run.title}`,
        prompt: promptParts.join("\n"),
        outputSchema: envelopeSchema(stage.edges.map((edge) => edge.to)),
        model: {
          instanceId: binding.instanceId,
          model: binding.model ?? "",
          ...(agentOptions && agentOptions.length > 0 ? { options: agentOptions } : {}),
        },
        project: existingThread ? undefined : (run.project_id ?? run.project_path ?? undefined),
        environment: undefined,
        thread: existingThread ?? undefined,
        launch: existingThread ? undefined : { runtimeMode: "full-access" },
      })
      .pipe(Effect.option);
    const turn = started._tag === "Some" ? started.value : null;
    if (!turn) {
      yield* failStageAndRun(
        stageRunId,
        "dispatch-failed",
        `Stage '${stage.name}' could not be dispatched to ${binding.instanceId}/${binding.model ?? "default"}.`,
        true,
      );
      return;
    }
    if (turn.failed) {
      yield* failStageAndRun(stageRunId, "dispatch-failed", turn.failed, true);
      return;
    }
    yield* store.upsertWorkerSession({ runId, worker: stage.worker, threadId: turn.threadId });
    if (stageRun.status === "dispatching") {
      stageRun = yield* store.transitionStage(stageRunId, "running", {
        threadId: turn.threadId,
        turnId: turn.turnId,
      });
    }

    const resultOption = yield* agents
      .result(turn, { quiet: Duration.seconds(90) })
      .pipe(Effect.option);
    const result = resultOption._tag === "Some" ? resultOption.value : null;
    const after = yield* store.getRun(runId);
    if (!after || after.status === "cancelled") return;
    if (!result) {
      yield* failStageAndRun(
        stageRunId,
        "turn-failed",
        `Stage '${stage.name}' turn could not be read back.`,
        true,
      );
      return;
    }
    if (result.ending !== "completed") {
      yield* failStageAndRun(
        stageRunId,
        result.ending === "stopped" ? "turn-stopped" : "turn-failed",
        result.detail || `Stage '${stage.name}' turn ${result.ending}.`,
        result.ending === "failed",
      );
      return;
    }

    const envelope = parseEnvelope(result.output);
    const artifactContent =
      envelope?.artifact ?? (result.reply.trim() || (envelope?.summary ?? ""));
    const artifact = yield* store.writeArtifact({
      runId,
      stageRunId,
      kind: "stage-output",
      name: `${stage.name}.md`,
      content: artifactContent,
      summary: envelope?.summary ?? undefined,
      actor: `worker:${stage.worker}`,
    });

    if (envelope?.blocked) {
      yield* store.transitionStage(stageRunId, "failed", {
        outputArtifactId: artifact.artifact_id,
        errorCode: "needs-human",
        statusMessage: envelope.blocked,
        retryable: false,
      });
      yield* store
        .transitionRun(runId, "blocked", { statusMessage: envelope.blocked })
        .pipe(Effect.ignore);
      return;
    }

    const gateToOpen = stage.gates.find(
      (gate) => gate.when === null || envelope === null || envelope.openGates.includes(gate.name),
    );
    if (gateToOpen) {
      yield* store.openGate({
        runId,
        stageRunId,
        name: gateToOpen.name,
        prompt: gateToOpen.prompt,
        expectedOutputs: gateToOpen.outputs,
        whenText: gateToOpen.when,
        materialArtifactId: artifact.artifact_id,
      });
      return;
    }

    stageRun = yield* store.transitionStage(stageRunId, "succeeded", {
      outputArtifactId: artifact.artifact_id,
    });
    yield* scoreStage(stageRun, stage, artifactContent);
    const routed = yield* routeFrom(stageRun, stage, envelope, result.reply, null);
    if (!routed) return;
  }
});
