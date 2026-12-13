// Open Factory Spec 0.1 definitions: load, validate, and resolve a factory folder.
// Pure over file snapshots so the service owns all I/O. Desktop bindings live
// under `x-t3`, which SPEC section 1 reserves for runtime extensions.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- content hashing has no sync Effect counterpart.
import * as NodeCrypto from "node:crypto";

import type { FactoryBinding, FactoryProblem, FactoryStage } from "@t3tools/contracts";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parse as parseYaml } from "yaml";

export interface FactoryFile {
  readonly rel: string;
  readonly content: string;
}

type YamlRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is YamlRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): YamlRecord => (isRecord(value) ? value : {});
const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const asStringArray = (value: unknown): ReadonlyArray<string> =>
  asArray(value).filter((entry): entry is string => typeof entry === "string");

export const HARNESS_TO_INSTANCE: Readonly<Record<string, string>> = {
  muse: "muse",
  "muse-code": "muse",
  claude: "claudeAgent",
  "claude-code": "claudeAgent",
  codex: "codex",
  antigravity: "antigravity",
  gemini: "antigravity",
  opencode: "opencode",
  pi: "pi",
  // Warp's own harness has no desktop equivalent; the default factory agent stands in.
  oz: "muse",
};

/** The reasoning option each driver names its own way in `t3 thread start --option`. */
export const DRIVER_EFFORT_OPTION: Readonly<Record<string, string>> = {
  muse: "reasoningEffort",
  codex: "reasoningEffort",
  claudeAgent: "effort",
  antigravity: "thought_level",
  opencode: "variant",
  pi: "thinking",
  fx: "effort",
};

/** The part of the live provider catalogue worker resolution is allowed to see. */
export interface FactoryProviderCatalogEntry {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled: boolean;
  readonly models: ReadonlyArray<{ readonly slug: string }>;
}

export interface LoadedWorker {
  readonly name: string;
  readonly frontmatter: YamlRecord;
  readonly body: string;
  readonly rel: string;
}

export interface LoadedScorer {
  readonly slug: string;
  readonly frontmatter: YamlRecord;
  readonly body: string;
  readonly rel: string;
}

export interface LoadedFactory {
  readonly factory: YamlRecord | null;
  readonly workers: ReadonlyMap<string, LoadedWorker>;
  readonly runners: ReadonlyMap<
    string,
    { readonly name: string; readonly data: YamlRecord; readonly rel: string }
  >;
  readonly scorers: ReadonlyArray<LoadedScorer>;
  readonly automations: ReadonlyArray<{
    readonly name: string;
    readonly frontmatter: YamlRecord;
    readonly rel: string;
  }>;
  readonly files: ReadonlyArray<FactoryFile>;
  readonly fileByRel: ReadonlyMap<string, string>;
  readonly loadErrors: ReadonlyArray<FactoryProblem>;
}

export function parseFrontmatter(
  text: string,
  fileLabel: string,
): { data: YamlRecord; body: string } {
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`${fileLabel}: file must begin with a --- frontmatter fence`);
  }
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) throw new Error(`${fileLabel}: missing closing --- frontmatter fence`);
  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const parsed: unknown = raw.trim() ? parseYaml(raw) : {};
  return { data: asRecord(parsed), body };
}

export const OFS_DIRS = [
  "workers",
  "runners",
  "stages",
  "scorers",
  "automations",
  "skills",
  "webhooks",
  "benchmarks",
] as const;

export const isFactoryFile = (rel: string): boolean =>
  rel === "factory.yaml" || OFS_DIRS.some((dir) => rel.startsWith(`${dir}/`));

export function hashFactoryFiles(files: ReadonlyArray<FactoryFile>): string {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of files) {
    hash.update(file.rel);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function loadFactoryFromFiles(allFiles: ReadonlyArray<FactoryFile>): LoadedFactory {
  const files = allFiles.filter((file) => isFactoryFile(file.rel));
  const fileByRel = new Map(files.map((file) => [file.rel, file.content]));
  const errors: Array<FactoryProblem> = [];
  const read = (rel: string): string | null => fileByRel.get(rel) ?? null;

  let factory: YamlRecord | null = null;
  const factoryText = read("factory.yaml");
  if (factoryText === null) {
    errors.push({
      file: "factory.yaml",
      rule: "layout",
      message: "factory.yaml is required at the factory root",
    });
  } else {
    try {
      const parsed: unknown = parseYaml(factoryText);
      factory = asRecord(parsed);
    } catch (cause) {
      errors.push({
        file: "factory.yaml",
        rule: "yaml",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const workers = new Map<string, LoadedWorker>();
  for (const file of files) {
    const match = /^workers\/([^/]+)\/worker\.md$/.exec(file.rel);
    if (!match?.[1]) continue;
    try {
      const { data, body } = parseFrontmatter(file.content, file.rel);
      workers.set(match[1], { name: match[1], frontmatter: data, body, rel: file.rel });
    } catch (cause) {
      errors.push({
        file: file.rel,
        rule: "frontmatter",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const runners = new Map<string, { name: string; data: YamlRecord; rel: string }>();
  for (const file of files) {
    const match = /^runners\/([^/]+)\.yaml$/.exec(file.rel);
    if (!match?.[1]) continue;
    try {
      runners.set(match[1], {
        name: match[1],
        data: asRecord(parseYaml(file.content) as unknown),
        rel: file.rel,
      });
    } catch (cause) {
      errors.push({
        file: file.rel,
        rule: "yaml",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const scorers: Array<LoadedScorer> = [];
  for (const file of files) {
    const match = /^scorers\/([^/]+)\/scorer\.md$/.exec(file.rel);
    if (!match?.[1]) continue;
    try {
      const { data, body } = parseFrontmatter(file.content, file.rel);
      scorers.push({ slug: match[1], frontmatter: data, body, rel: file.rel });
    } catch (cause) {
      errors.push({
        file: file.rel,
        rule: "frontmatter",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const automations: Array<{ name: string; frontmatter: YamlRecord; rel: string }> = [];
  for (const file of files) {
    const match = /^automations\/([^/]+)\/automation\.md$/.exec(file.rel);
    if (!match?.[1]) continue;
    try {
      const { data } = parseFrontmatter(file.content, file.rel);
      automations.push({ name: match[1], frontmatter: data, rel: file.rel });
    } catch (cause) {
      errors.push({
        file: file.rel,
        rule: "frontmatter",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return { factory, workers, runners, scorers, automations, files, fileByRel, loadErrors: errors };
}

export interface BlueprintEdge {
  readonly to: string;
  readonly when: string | null;
}

export const normalizeEdges = (to: unknown): ReadonlyArray<BlueprintEdge> => {
  if (typeof to === "string") return [{ to, when: null }];
  return asArray(to).flatMap((entry) => {
    const record = asRecord(entry);
    const stage = asString(record.stage);
    return stage ? [{ to: stage, when: asString(record.when) }] : [];
  });
};

export interface BlueprintStageRecord extends YamlRecord {
  readonly name: string;
}

export const blueprintStages = (
  factory: YamlRecord | null,
): {
  stages: ReadonlyArray<BlueprintStageRecord>;
  startTo: ReadonlyArray<string>;
  worker: string | null;
} => {
  const blueprint = asRecord(factory?.blueprint);
  const stageMap = asRecord(blueprint.stages);
  const stages = Object.entries(stageMap).map(([name, value]) => ({ ...asRecord(value), name }));
  const startTo = normalizeEdges(asRecord(blueprint.start).to).map((edge) => edge.to);
  return { stages, startTo, worker: asString(blueprint.worker) };
};

export type FactorySchemaDocs = Readonly<Record<string, unknown>>;

export interface CompiledValidators {
  readonly factory: ((data: unknown) => boolean) & {
    errors?: ReadonlyArray<{ instancePath: string; message?: string }> | null;
  };
  readonly worker: ((data: unknown) => boolean) & {
    errors?: ReadonlyArray<{ instancePath: string; message?: string }> | null;
  };
  readonly runner: ((data: unknown) => boolean) & {
    errors?: ReadonlyArray<{ instancePath: string; message?: string }> | null;
  };
  readonly scorer: ((data: unknown) => boolean) & {
    errors?: ReadonlyArray<{ instancePath: string; message?: string }> | null;
  };
  readonly automation: ((data: unknown) => boolean) & {
    errors?: ReadonlyArray<{ instancePath: string; message?: string }> | null;
  };
}

export const compileValidators = (schemas: FactorySchemaDocs): CompiledValidators => {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  for (const [name, schema] of Object.entries(schemas)) {
    ajv.addSchema(schema as Record<string, unknown>, `${name}.schema.json`);
  }
  const get = (name: string) => {
    const validate = ajv.getSchema(`${name}.schema.json`);
    if (!validate) throw new Error(`Missing OFS schema: ${name}`);
    return validate as CompiledValidators["factory"];
  };
  return {
    factory: get("factory"),
    worker: get("worker"),
    runner: get("runner"),
    scorer: get("scorer"),
    automation: get("automation"),
  };
};

const schemaProblems = (
  validate: CompiledValidators["factory"],
  file: string,
): ReadonlyArray<FactoryProblem> =>
  (validate.errors ?? []).map((error) => ({
    file,
    rule: "schema",
    message: `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
  }));

export interface FactoryValidation {
  readonly ok: boolean;
  readonly errors: ReadonlyArray<FactoryProblem>;
  readonly warnings: ReadonlyArray<FactoryProblem>;
}

export const validateFactory = (
  loaded: LoadedFactory,
  validators: CompiledValidators,
): FactoryValidation => {
  const errors: Array<FactoryProblem> = [...loaded.loadErrors];
  const warnings: Array<FactoryProblem> = [];
  const { factory, workers, runners, scorers, automations } = loaded;

  if (factory && !validators.factory(factory))
    errors.push(...schemaProblems(validators.factory, "factory.yaml"));
  for (const worker of workers.values()) {
    if (!validators.worker(worker.frontmatter))
      errors.push(...schemaProblems(validators.worker, worker.rel));
  }
  for (const runner of runners.values()) {
    if (!validators.runner(runner.data))
      errors.push(...schemaProblems(validators.runner, runner.rel));
  }
  for (const scorer of scorers) {
    if (!validators.scorer(scorer.frontmatter))
      errors.push(...schemaProblems(validators.scorer, scorer.rel));
    if (!scorer.body.trim()) {
      errors.push({
        file: scorer.rel,
        rule: "SPEC 5.7",
        message: "scorer rubric body must be non-empty",
      });
    }
  }
  for (const automation of automations) {
    if (!validators.automation(automation.frontmatter)) {
      errors.push(...schemaProblems(validators.automation, automation.rel));
    }
  }
  if (!factory) return { ok: false, errors, warnings };

  if (workers.size === 0) {
    errors.push({
      file: "workers/",
      rule: "SPEC 5.2",
      message: "a factory must declare at least one worker",
    });
  }
  const foremen = [...workers.values()].filter(
    (worker) => worker.frontmatter.workerRole === "foreman",
  );
  if (foremen.length !== 1) {
    errors.push({
      file: "workers/",
      rule: "SPEC 5.2",
      message: `exactly one worker must declare workerRole: foreman (found ${foremen.length})`,
    });
  }
  const foremanName = foremen[0]?.name ?? null;

  const checkRunner = (ref: unknown, file: string) => {
    if (typeof ref === "string" && ref && !runners.has(ref)) {
      errors.push({
        file,
        rule: "SPEC 5.2/5.5",
        message: `runner '${ref}' is referenced but runners/${ref}.yaml does not exist`,
      });
    }
  };
  checkRunner(asRecord(factory.workerDefaults).runner, "factory.yaml");
  checkRunner(asRecord(factory.scorerDefaults).runner, "factory.yaml");
  for (const worker of workers.values()) checkRunner(worker.frontmatter.runner, worker.rel);

  const repoKeys = new Set(
    asArray(factory.repositories).map((repo) => {
      const record = asRecord(repo);
      return `${asString(record.owner) ?? ""}/${asString(record.name) ?? ""}`;
    }),
  );
  for (const worker of workers.values()) {
    for (const repo of asArray(worker.frontmatter.requiredRepos)) {
      const record = asRecord(repo);
      const key = `${asString(record.owner) ?? ""}/${asString(record.name) ?? ""}`;
      if (!repoKeys.has(key)) {
        errors.push({
          file: worker.rel,
          rule: "SPEC 5.1",
          message: `requiredRepos entry ${key} is not declared in factory.yaml repositories`,
        });
      }
    }
    if (worker.frontmatter.spawnableBy !== undefined) {
      if (factory.blueprint !== undefined) {
        errors.push({
          file: worker.rel,
          rule: "SPEC 5.2",
          message: "spawnableBy must not be declared when factory.yaml defines a blueprint",
        });
      }
      for (const name of asStringArray(worker.frontmatter.spawnableBy)) {
        if (!workers.has(name)) {
          errors.push({
            file: worker.rel,
            rule: "SPEC 5.2",
            message: `spawnableBy names unknown worker '${name}'`,
          });
        }
      }
    }
  }
  if (asArray(factory.codeForges).length > 1) {
    for (const repo of asArray(factory.repositories)) {
      const record = asRecord(repo);
      if (!asString(record.codeForge)) {
        errors.push({
          file: "factory.yaml",
          rule: "SPEC 5.1",
          message: `repository ${asString(record.owner) ?? ""}/${asString(record.name) ?? ""} must declare codeForge when multiple forges are listed`,
        });
      }
    }
  }

  const stageNames = new Set<string>();
  if (factory.blueprint !== undefined) {
    const { stages, startTo, worker } = blueprintStages(factory);
    if (worker !== foremanName) {
      errors.push({
        file: "factory.yaml",
        rule: "SPEC 5.3",
        message: `blueprint.worker must name the foreman worker ('${foremanName ?? ""}'), found '${worker ?? ""}'`,
      });
    }
    for (const stage of stages) {
      stageNames.add(stage.name);
      const workerName = asString(stage.worker) ?? "";
      if (!workers.has(workerName)) {
        errors.push({
          file: "factory.yaml",
          rule: "SPEC 5.3",
          message: `stage '${stage.name}' names unknown worker '${workerName}'`,
        });
      }
      if (stage.start !== undefined || stage.stages !== undefined) {
        warnings.push({
          file: "factory.yaml",
          rule: "runtime",
          message: `stage '${stage.name}' is a nested scope; the desktop runtime executes flat scopes only`,
        });
      }
      const promptFile = isRecord(stage.prompt) ? asString(stage.prompt.file) : null;
      if (promptFile && !loaded.fileByRel.has(promptFile)) {
        errors.push({
          file: "factory.yaml",
          rule: "SPEC 5.3",
          message: `stage '${stage.name}' prompt file '${promptFile}' does not exist`,
        });
      }
      for (const edge of normalizeEdges(stage.to)) {
        if (edge.to !== "end" && !stages.some((other) => other.name === edge.to)) {
          errors.push({
            file: "factory.yaml",
            rule: "SPEC 5.3",
            message: `stage '${stage.name}' transitions to unknown stage '${edge.to}'`,
          });
        }
      }
    }
    for (const target of startTo) {
      if (target === "end") {
        errors.push({
          file: "factory.yaml",
          rule: "SPEC 5.3",
          message: "blueprint.start.to must not target 'end'",
        });
      } else if (!stageNames.has(target)) {
        errors.push({
          file: "factory.yaml",
          rule: "SPEC 5.3",
          message: `blueprint.start.to targets unknown stage '${target}'`,
        });
      }
    }
    const adjacency = new Map(
      stages.map((stage) => [stage.name, normalizeEdges(stage.to).map((edge) => edge.to)]),
    );
    const seen = new Set<string>();
    const queue = [...startTo];
    let reachesEnd = false;
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === undefined) break;
      if (next === "end") {
        reachesEnd = true;
        break;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(adjacency.get(next) ?? []));
    }
    if (!reachesEnd) {
      errors.push({
        file: "factory.yaml",
        rule: "SPEC 5.3",
        message: "'end' is not reachable from blueprint.start",
      });
    }
  }

  const scorerNames = new Set<string>();
  for (const scorer of scorers) {
    const frontmatter = scorer.frontmatter;
    const name = asString(frontmatter.name);
    if (name) {
      if (scorerNames.has(name))
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: `duplicate scorer name '${name}'`,
        });
      scorerNames.add(name);
    }
    for (const workerName of asStringArray(frontmatter.workers)) {
      if (!workers.has(workerName))
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: `scorer targets unknown worker '${workerName}'`,
        });
    }
    for (const stageName of asStringArray(frontmatter.stages)) {
      if (!stageNames.has(stageName))
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: `scorer targets unknown blueprint stage '${stageName}'`,
        });
    }
    const labels = asArray(frontmatter.labels).map(asRecord);
    const passingScore =
      typeof frontmatter.passingScore === "number" ? frontmatter.passingScore : null;
    if (labels.length > 0 && passingScore !== null) {
      const values = labels.map((label) => asString(label.value) ?? "");
      if (new Set(values).size !== values.length) {
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: "scorer label values must be unique",
        });
      }
      const scores = labels.map((label) =>
        typeof label.score === "number" ? label.score : Number.NaN,
      );
      if (!scores.some((score) => score >= passingScore)) {
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: "scorer needs at least one label at or above passingScore",
        });
      }
      if (!scores.some((score) => score < passingScore)) {
        errors.push({
          file: scorer.rel,
          rule: "SPEC 5.7",
          message: "scorer needs at least one label below passingScore",
        });
      }
    }
  }

  for (const automation of automations) {
    const workerName = asString(automation.frontmatter.worker);
    if (workerName && !workers.has(workerName)) {
      errors.push({
        file: automation.rel,
        rule: "SPEC 5.4",
        message: `automation targets unknown worker '${workerName}'`,
      });
    }
    const stageName = asString(automation.frontmatter.stage);
    if (stageName && !stageNames.has(stageName)) {
      errors.push({
        file: automation.rel,
        rule: "SPEC 5.4",
        message: `automation targets unknown stage '${stageName}'`,
      });
    }
  }

  return { ok: errors.length === 0, errors, warnings };
};

interface HarnessResolution {
  readonly type: string | null;
  readonly model: string | null;
  readonly reasoningLevel: string | null;
}

const harnessFromDefaults = (workerDefaults: YamlRecord): HarnessResolution | null => {
  const harness = asRecord(workerDefaults.harness);
  if (workerDefaults.harness !== undefined) {
    return {
      type: asString(harness.type),
      model: asString(harness.model),
      reasoningLevel: asString(harness.reasoningLevel),
    };
  }
  const model = asString(workerDefaults.model);
  return model ? { type: null, model, reasoningLevel: null } : null;
};

const mergeHarness = (base: HarnessResolution | null, override: YamlRecord): HarnessResolution => {
  // SPEC section 4: null type/model inherits; null or empty reasoningLevel clears.
  const out: { type: string | null; model: string | null; reasoningLevel: string | null } = {
    type: base?.type ?? null,
    model: base?.model ?? null,
    reasoningLevel: base?.reasoningLevel ?? null,
  };
  if ("type" in override && override.type !== null) out.type = asString(override.type);
  if ("model" in override && override.model !== null) out.model = asString(override.model);
  if ("reasoningLevel" in override) out.reasoningLevel = asString(override.reasoningLevel);
  return out;
};

export interface ResolvedWorker extends FactoryBinding {
  readonly warnings: ReadonlyArray<string>;
}

export const resolveWorker = (
  loaded: LoadedFactory,
  workerName: string,
  providers: ReadonlyArray<FactoryProviderCatalogEntry>,
): ResolvedWorker | null => {
  const worker = loaded.workers.get(workerName);
  if (!worker || !loaded.factory) return null;
  const factory = loaded.factory;
  const warnings: Array<string> = [];
  let harness = harnessFromDefaults(asRecord(factory.workerDefaults));
  if (isRecord(worker.frontmatter.harness))
    harness = mergeHarness(harness, worker.frontmatter.harness);
  else if (worker.frontmatter.model !== undefined && worker.frontmatter.model !== null) {
    harness = { type: null, model: asString(worker.frontmatter.model), reasoningLevel: null };
  }
  const runner =
    asString(worker.frontmatter.runner) ?? asString(asRecord(factory.workerDefaults).runner);
  const xT3 = asRecord(worker.frontmatter["x-t3"]);
  let instanceId = asString(xT3.providerInstanceId);
  if (!instanceId && harness?.type) instanceId = HARNESS_TO_INSTANCE[harness.type] ?? null;
  if (!instanceId) {
    instanceId = "muse";
    warnings.push(
      `worker '${workerName}' has no x-t3 binding and its harness is unmapped; defaulting to provider 'muse'`,
    );
  }
  const provider = providers.find((entry) => entry.instanceId === instanceId) ?? null;
  if (provider && !provider.enabled)
    warnings.push(`worker '${workerName}': provider '${instanceId}' is disabled in T3 Code`);
  // A definition may name a model this machine's catalogue does not carry right now
  // (written for another runtime, or the catalogue changed). Dispatching it anyway
  // would fail the stage before it starts, so fall back to the provider's first model.
  const namedModel = harness?.model ?? null;
  const model =
    namedModel && (!provider || provider.models.some((entry) => entry.slug === namedModel))
      ? namedModel
      : (provider?.models[0]?.slug ?? namedModel);
  if (provider && namedModel && model !== namedModel) {
    warnings.push(
      `worker '${workerName}': model '${namedModel}' is not in provider '${instanceId}' catalogue right now; using '${model}'`,
    );
  }
  const driver = provider?.driver ?? instanceId;
  const effortOptionId = DRIVER_EFFORT_OPTION[driver] ?? DRIVER_EFFORT_OPTION[instanceId];
  const options =
    harness?.reasoningLevel && effortOptionId
      ? [{ id: effortOptionId, value: harness.reasoningLevel }]
      : undefined;
  return {
    worker: workerName,
    role: asString(worker.frontmatter.workerRole) ?? "custom",
    instanceId,
    model,
    ...(options ? { options } : {}),
    harness: harness?.type ?? null,
    runner,
    warnings,
  };
};

export interface FactoryScorerPlan {
  readonly name: string;
  readonly stages: ReadonlyArray<string> | null;
  readonly workers: ReadonlyArray<string> | null;
  readonly labels: ReadonlyArray<{ readonly value: string; readonly score: number }>;
  readonly passingScore: number;
  readonly rubric: string;
  /** The judge's provider instance and model, when the definition names one. */
  readonly judge: { readonly instanceId: string; readonly model: string } | null;
}

export interface FactoryPlan {
  readonly name: string;
  readonly description: string;
  readonly hash: string;
  readonly tagline: string | null;
  readonly bestFor: string | null;
  readonly startTo: ReadonlyArray<string>;
  readonly stages: ReadonlyArray<FactoryStage>;
  readonly workers: Readonly<Record<string, ResolvedWorker>>;
  readonly workerPrompts: Readonly<Record<string, string>>;
  readonly scorers: ReadonlyArray<FactoryScorerPlan>;
  readonly validation: FactoryValidation;
}

export const planFactory = (
  loaded: LoadedFactory,
  validators: CompiledValidators,
  providers: ReadonlyArray<FactoryProviderCatalogEntry>,
): FactoryPlan => {
  const validation = validateFactory(loaded, validators);
  const factory = loaded.factory ?? {};
  const { stages, startTo } = blueprintStages(loaded.factory);
  const workers: Record<string, ResolvedWorker> = {};
  for (const name of loaded.workers.keys()) {
    const resolved = resolveWorker(loaded, name, providers);
    if (resolved) workers[name] = resolved;
  }
  const stagePlans: Array<FactoryStage> = stages.map((stage) => {
    const workerName = asString(stage.worker) ?? "";
    const promptText =
      typeof stage.prompt === "string"
        ? stage.prompt
        : isRecord(stage.prompt) && asString(stage.prompt.file)
          ? (loaded.fileByRel.get(asString(stage.prompt.file) ?? "") ?? "")
          : "";
    const gates = Object.entries(asRecord(stage.gates)).map(([gateName, value]) => {
      const gate = asRecord(value);
      return {
        name: gateName,
        prompt: asString(gate.prompt) ?? "",
        outputs: asString(gate.outputs) ?? "",
        when: asString(gate.when),
      };
    });
    const resolved = workers[workerName];
    return {
      name: stage.name,
      worker: workerName,
      binding: resolved
        ? {
            worker: resolved.worker,
            role: resolved.role,
            instanceId: resolved.instanceId,
            model: resolved.model,
            ...(resolved.options ? { options: resolved.options } : {}),
            harness: resolved.harness,
            runner: resolved.runner,
          }
        : null,
      inputs: asString(stage.inputs) ?? "",
      outputs: asString(stage.outputs) ?? "",
      prompt: promptText,
      gates,
      edges: normalizeEdges(stage.to).map((edge) => ({ to: edge.to, when: edge.when })),
    };
  });
  const templateMeta = asRecord(asRecord(factory["x-t3"]).template);
  return {
    name: asString(factory.name) ?? "factory",
    description: asString(factory.description) ?? "",
    hash: hashFactoryFiles(loaded.files),
    tagline: asString(templateMeta.tagline),
    bestFor: asString(templateMeta.bestFor),
    startTo,
    stages: stagePlans,
    workers,
    workerPrompts: Object.fromEntries(
      [...loaded.workers.values()].map((worker) => [worker.name, worker.body]),
    ),
    scorers: loaded.scorers.map((scorer) => ({
      judge: ((): FactoryScorerPlan["judge"] => {
        const defaults = asRecord(factory.scorerDefaults);
        const own = scorer.frontmatter;
        const model =
          asString(own.model) ??
          asString(asRecord(own.harness).model) ??
          asString(defaults.model) ??
          asString(asRecord(defaults.harness).model);
        const harnessType =
          asString(asRecord(own.harness).type) ?? asString(asRecord(defaults.harness).type);
        const instanceId =
          asString(asRecord(own["x-t3"]).providerInstanceId) ??
          asString(asRecord(defaults["x-t3"]).providerInstanceId) ??
          (harnessType ? (HARNESS_TO_INSTANCE[harnessType] ?? null) : null);
        // Same catalogue fallback as workers: never dispatch a model the provider lacks.
        const provider = instanceId
          ? (providers.find((entry) => entry.instanceId === instanceId) ?? null)
          : null;
        const resolvedModel =
          model && (!provider || provider.models.some((entry) => entry.slug === model))
            ? model
            : (provider?.models[0]?.slug ?? model);
        return instanceId && resolvedModel ? { instanceId, model: resolvedModel } : null;
      })(),
      name: asString(scorer.frontmatter.name) ?? scorer.slug,
      stages:
        scorer.frontmatter.stages !== undefined ? asStringArray(scorer.frontmatter.stages) : null,
      workers:
        scorer.frontmatter.workers !== undefined ? asStringArray(scorer.frontmatter.workers) : null,
      labels: asArray(scorer.frontmatter.labels).flatMap((entry) => {
        const label = asRecord(entry);
        const value = asString(label.value);
        const score = typeof label.score === "number" ? label.score : null;
        return value !== null && score !== null ? [{ value, score }] : [];
      }),
      passingScore:
        typeof scorer.frontmatter.passingScore === "number" ? scorer.frontmatter.passingScore : 1,
      rubric: scorer.body,
    })),
    validation,
  };
};
