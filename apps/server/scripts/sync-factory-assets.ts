// oxlint-disable effecttsgo/node-builtin-import -- standalone asset generation uses synchronous Node I/O.
// oxlint-disable effecttsgo/global-console -- standalone maintenance command output.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { format } from "vite-plus/fmt";

const factoryDir = new URL("../src/factory/", import.meta.url);
const templatesDir = new URL("templates/", factoryDir);
const target = new URL("bundledTemplates.generated.ts", factoryDir);

interface EmbeddedFile {
  readonly rel: string;
  readonly content: string;
}

const listFiles = (dir: string, base = dir): ReadonlyArray<EmbeddedFile> =>
  NodeFS.readdirSync(dir, { withFileTypes: true })
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const full = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) return listFiles(full, base);
      return [
        {
          rel: full
            .slice(base.length + 1)
            .split(NodePath.sep)
            .join("/"),
          content: NodeFS.readFileSync(full, "utf8"),
        },
      ];
    });

const templatesPath = NodeURL.fileURLToPath(templatesDir);
const ids = NodeFS.readdirSync(templatesPath, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      NodeFS.existsSync(NodePath.join(templatesPath, entry.name, "factory.yaml")),
  )
  .map((entry) => entry.name)
  .toSorted();

const byId: Record<string, ReadonlyArray<EmbeddedFile>> = {};
for (const id of ids) {
  byId[id] = listFiles(NodePath.join(templatesPath, id));
}

const rendered = `// Generated from src/factory/templates by scripts/sync-factory-assets.ts. Do not edit.
// The packaged server has no template files on disk, so they travel in the bundle.
import type { FactoryFile } from "./FactoryDefinition.ts";

export const bundledTemplateIds: ReadonlyArray<string> = ${JSON.stringify(ids)};

export const bundledTemplateFiles: Readonly<Record<string, ReadonlyArray<FactoryFile>>> = ${JSON.stringify(byId)};
`;

const formatted = await format("bundledTemplates.generated.ts", rendered);
if (formatted.errors.length > 0) {
  throw new Error("Could not format bundledTemplates.generated.ts.");
}
const expected = formatted.code;

if (process.argv.includes("--check")) {
  const current = NodeFS.existsSync(target) ? NodeFS.readFileSync(target, "utf8") : "";
  if (current !== expected) {
    console.error(
      "bundledTemplates.generated.ts is stale. Run: node scripts/sync-factory-assets.ts",
    );
    process.exit(1);
  }
  console.log("bundledTemplates.generated.ts is up to date.");
} else {
  NodeFS.writeFileSync(target, expected);
  console.log(`Wrote ${ids.length} bundled factory templates to bundledTemplates.generated.ts.`);
}
