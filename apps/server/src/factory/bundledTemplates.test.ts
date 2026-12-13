// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test compares the embedded copy against the files on disk.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test compares the embedded copy against the files on disk.
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { bundledTemplateFiles, bundledTemplateIds } from "./bundledTemplates.generated.ts";
import type { FactoryFile } from "./FactoryDefinition.ts";

const templatesRoot = NodePath.join(import.meta.dirname, "templates");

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

const byRel = (files: ReadonlyArray<FactoryFile>): ReadonlyArray<FactoryFile> =>
  [...files].toSorted((a, b) => a.rel.localeCompare(b.rel));

describe("bundled factory templates", () => {
  it("embeds every template folder that ships on disk", () => {
    const onDisk = NodeFS.readdirSync(templatesRoot, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          NodeFS.existsSync(NodePath.join(templatesRoot, entry.name, "factory.yaml")),
      )
      .map((entry) => entry.name)
      .toSorted();
    assert.deepStrictEqual([...bundledTemplateIds], onDisk);
  });

  it("matches the disk files byte for byte (run scripts/sync-factory-assets.ts)", () => {
    for (const id of bundledTemplateIds) {
      assert.deepStrictEqual(
        byRel(bundledTemplateFiles[id] ?? []),
        byRel(listFiles(NodePath.join(templatesRoot, id))),
      );
    }
  });
});
