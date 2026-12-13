// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test reads the bundled template files as they ship.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test reads the bundled template files as they ship.
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  compileValidators,
  loadFactoryFromFiles,
  planFactory,
  type FactoryFile,
  type FactoryProviderCatalogEntry,
} from "./FactoryDefinition.ts";

const here = import.meta.dirname;

const listFiles = (dir: string, base = dir): ReadonlyArray<FactoryFile> =>
  NodeFS.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, base);
    return [
      {
        rel: full
          .slice(base.length + 1)
          .split("\\")
          .join("/"),
        content: NodeFS.readFileSync(full, "utf8"),
      },
    ];
  });

const schemaDocs = (): Readonly<Record<string, unknown>> => {
  const dir = NodePath.join(here, "schemas");
  const docs: Record<string, unknown> = {};
  for (const name of NodeFS.readdirSync(dir)) {
    if (!name.endsWith(".schema.json")) continue;
    docs[name.slice(0, -".schema.json".length)] = JSON.parse(
      NodeFS.readFileSync(NodePath.join(dir, name), "utf8"),
    ) as unknown;
  }
  return docs;
};

const providers: ReadonlyArray<FactoryProviderCatalogEntry> = [
  {
    instanceId: "muse",
    driver: "muse",
    enabled: true,
    models: [{ slug: "muse-wonder-full-1.0" }, { slug: "muse-spark-1.3" }],
  },
  {
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    models: [{ slug: "gpt-6.3-astra" }, { slug: "gpt-6.2-sol" }],
  },
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    models: [
      { slug: "claude-opus-5-5" },
      { slug: "claude-sonnet-5-5" },
      { slug: "claude-haiku-5-5" },
    ],
  },
  {
    instanceId: "antigravity",
    driver: "antigravity",
    enabled: true,
    models: [{ slug: "gemini-4-neon" }, { slug: "gemini-4-carbon" }],
  },
];

describe("bundled factory templates", () => {
  const templatesDir = NodePath.join(here, "templates");
  const templateIds = NodeFS.readdirSync(templatesDir).filter((name) =>
    NodeFS.statSync(NodePath.join(templatesDir, name)).isDirectory(),
  );
  const validators = compileValidators(schemaDocs());

  it("ships at least the default factory", () => {
    assert.include(templateIds, "default-factory");
  });

  it.each(templateIds)("%s validates against OFS 0.1 and resolves every stage", (id: string) => {
    const loaded = loadFactoryFromFiles(listFiles(NodePath.join(templatesDir, id)));
    const plan = planFactory(loaded, validators, providers);
    assert.deepEqual(
      plan.validation.errors.map((error) => `${error.file} ${error.rule}: ${error.message}`),
      [],
    );
    assert.isTrue(plan.validation.ok);
    assert.isAbove(plan.stages.length, 1);
    for (const stage of plan.stages) {
      assert.isNotNull(stage.binding, `stage ${stage.name} has no binding`);
      assert.isString(stage.binding?.instanceId);
    }
  });

  it("the default factory runs its stations on different agents", () => {
    const loaded = loadFactoryFromFiles(listFiles(NodePath.join(templatesDir, "default-factory")));
    const plan = planFactory(loaded, validators, providers);
    const byStage = new Map(plan.stages.map((stage) => [stage.name, stage.binding?.instanceId]));
    assert.equal(byStage.get("triage"), "antigravity");
    assert.equal(byStage.get("spec"), "claudeAgent");
    assert.equal(byStage.get("implement"), "codex");
    assert.equal(byStage.get("handoff"), "muse");
    const spec = plan.stages.find((stage) => stage.name === "spec");
    assert.deepEqual(
      spec?.gates.map((gate) => gate.name),
      ["spec_signoff"],
    );
  });

  it("a second foreman is a validation error, not a silent pick", () => {
    const files = listFiles(NodePath.join(templatesDir, "fast-bugfix")).map((file) =>
      file.rel === "workers/implementer/worker.md"
        ? { ...file, content: file.content.replace("workerRole: implement", "workerRole: foreman") }
        : file,
    );
    const plan = planFactory(loadFactoryFromFiles(files), validators, providers);
    assert.isFalse(plan.validation.ok);
    assert.isTrue(
      plan.validation.errors.some((error) => error.message.includes("exactly one worker")),
    );
  });
});
