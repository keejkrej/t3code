import { type EnvironmentId, type FactoryProblem } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, CopyIcon, SaveIcon } from "lucide-react";
import { memo, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";

/**
 * The factory's settings: its OFS definition files. A save is planned first —
 * an invalid definition comes back with its problems and nothing is written.
 */
export const FactoryDefinitionEditor = memo(function FactoryDefinitionEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly templateId: string;
}) {
  const gt = useGT();
  const detail = useEnvironmentQuery(
    serverEnvironment.factoryTemplate({
      environmentId: props.environmentId,
      input: { templateId: props.templateId },
    }),
  );
  const saveFile = useAtomCommand(serverEnvironment.factorySaveTemplate, {
    label: "factory save template",
    reportFailure: false,
  });
  const [pickedPath, setPickedPath] = useState<string>("factory.yaml");
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [problems, setProblems] = useState<ReadonlyArray<FactoryProblem>>([]);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [instruction, setInstruction] = useState("");
  const [copied, setCopied] = useState(false);

  if (detail.isPending && !detail.data) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!detail.data) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {detail.error ?? gt`This factory definition could not be read.`}
      </p>
    );
  }

  const { template, files } = detail.data;
  const file = files.find((entry) => entry.path === pickedPath) ?? files[0];
  const content = file ? (drafts.get(file.path) ?? file.content) : "";
  const dirty = file ? content !== file.content : false;

  const save = async () => {
    if (!file) return;
    setSavedNote(null);
    const result = await saveFile({
      environmentId: props.environmentId,
      input: { templateId: props.templateId, path: file.path, content },
    });
    if (result._tag === "Failure") {
      setProblems([
        { file: file.path, rule: "runtime", message: gt`The save could not be completed.` },
      ]);
      return;
    }
    const saved = Option.getOrUndefined(AsyncResult.value(result));
    if (!saved) return;
    setProblems(saved.problems);
    if (saved.changed) {
      setDrafts((current) => {
        const next = new Map(current);
        next.delete(file.path);
        return next;
      });
      setSavedNote(gt`Saved. Runs already going keep their pinned definition.`);
      detail.refresh();
    }
  };

  const customizePrompt = [
    `Customize the software factory "${template.name}" (template id: ${template.id}).`,
    `Its definition lives in ${template.directory} (factory.yaml plus workers/).`,
    instruction.trim()
      ? `Requested change: ${instruction.trim()}`
      : "Requested change: (describe it here)",
    "Edit the definition files, keep them valid against the Open Factory Spec 0.1, and summarize what changed. Do not start a factory run.",
  ].join("\n");

  return (
    <div className="flex min-h-0 flex-1">
      <div className="w-64 shrink-0 border-r border-border max-md:hidden">
        <ScrollArea className="h-full">
          <div className="flex flex-col gap-3 p-3">
            <div>
              <h2 className="text-xs font-semibold">{template.name}</h2>
              <p className="mt-0.5 break-all font-mono text-2xs text-muted-foreground">
                {template.directory}
              </p>
              <p className="mt-1 flex items-center gap-1">
                <Badge variant="outline" size="sm">
                  gen {template.generation}
                </Badge>
                <Badge variant={template.editable ? "secondary" : "outline"} size="sm">
                  {template.editable ? gt`editable` : gt`bundled`}
                </Badge>
              </p>
            </div>
            <nav className="flex flex-col gap-0.5" aria-label={gt`Definition files`}>
              {files.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => setPickedPath(entry.path)}
                  className={cn(
                    "rounded px-2 py-1 text-left font-mono text-2xs",
                    file?.path === entry.path ? "bg-accent/50" : "hover:bg-accent/25",
                    drafts.has(entry.path) && "font-semibold",
                  )}
                >
                  {entry.path}
                  {drafts.has(entry.path) ? " •" : ""}
                </button>
              ))}
            </nav>
            <div className="flex flex-col gap-2 rounded-md border border-border px-2.5 py-2">
              <p className="flex items-center gap-1.5 text-xs font-medium">
                <BotIcon aria-hidden className="size-3.5" />
                <T>Ask an agent to customize</T>
              </p>
              <Textarea
                rows={3}
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                placeholder={gt`For example: add a security review station after implement, on Claude.`}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(customizePrompt).then(() => setCopied(true));
                }}
              >
                {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                <T>Copy agent prompt</T>
              </Button>
              <p className="text-2xs text-muted-foreground">
                <T>Paste it into any chat here; the agent edits the same files this page saves.</T>
              </p>
            </div>
          </div>
        </ScrollArea>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          <span className="font-mono text-xs">{file?.path}</span>
          {dirty ? (
            <Badge variant="warning" size="sm">
              <T>unsaved</T>
            </Badge>
          ) : null}
          <Button
            className="ml-auto"
            size="sm"
            disabled={!dirty || !template.editable}
            onClick={() => void save()}
          >
            <SaveIcon aria-hidden />
            <T>Validate and save</T>
          </Button>
        </div>
        {problems.length > 0 ? (
          <ul className="flex flex-col gap-1 border-b border-border bg-destructive/5 px-4 py-2 text-xs">
            {problems.map((problem) => (
              <li key={`${problem.file}:${problem.rule}:${problem.message}`}>
                <span className="font-mono">{problem.file}</span> · {problem.rule}:{" "}
                {problem.message}
              </li>
            ))}
          </ul>
        ) : null}
        {savedNote ? (
          <p className="border-b border-border bg-success/8 px-4 py-2 text-xs">{savedNote}</p>
        ) : null}
        <Textarea
          className="min-h-0 flex-1 resize-none"
          value={content}
          readOnly={!template.editable}
          onChange={(event) => {
            if (!file) return;
            setDrafts((current) => new Map(current).set(file.path, event.target.value));
          }}
          aria-label={gt`Factory definition file`}
        />
      </div>
    </div>
  );
});
