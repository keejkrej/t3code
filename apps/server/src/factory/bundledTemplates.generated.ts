// Generated from src/factory/templates by scripts/sync-factory-assets.ts. Do not edit.
// The packaged server has no template files on disk, so they travel in the bundle.
import type { FactoryFile } from "./FactoryDefinition.ts";

export const bundledTemplateIds: ReadonlyArray<string> = [
  "default-factory",
  "fast-bugfix",
  "greenfield-app",
];

export const bundledTemplateFiles: Readonly<Record<string, ReadonlyArray<FactoryFile>>> = {
  "default-factory": [
    {
      rel: "automations/github-issue-labeled/automation.md",
      content:
        "---\ndisplayName: GitHub issue labeled factory-ready\ntriggers:\n  - provider: github\n    event: issue_labeled\n    filter:\n      labels:\n        in:\n          - factory-ready\nx-t3:\n  desktopStatus: declared-not-connected\n  note: >-\n    On the desktop runtime this trigger is declared for spec compatibility.\n    v1 starts runs from the Factory View composer or a T3 scheduled task.\n    Connecting real GitHub label events needs a webhook listener and is a\n    documented next step, not a silent gap.\n---\n\nTake the labeled GitHub issue as the goal and run it through this factory's\nblueprint. Link the resulting spec, change, and verification evidence back to\nthe issue.\n",
    },
    {
      rel: "factory.yaml",
      content:
        "schemaVersion: \"0.1\"\nname: default-factory\ndescription: >-\n  The default desktop software factory. One goal in, a reviewed and verified\n  change out. Each station runs on a different agent registered in T3 Code,\n  using the subscriptions already signed in on this machine.\n\ncodeForges:\n  - github\n\nrepositories:\n  - owner: local\n    name: demo-target\n    x-t3:\n      localPath: demo-target\n\nworkerDefaults:\n  harness:\n    type: muse\n    model: muse-wonder-full-1.0\n    reasoningLevel: high\n    auth:\n      source: environment\n  runner: desktop-windows\n\nscorerDefaults:\n  model: claude-haiku-5-5\n  runner: desktop-windows\n  x-t3:\n    providerInstanceId: claudeAgent\n\nx-t3:\n  template:\n    tagline: Full delivery line for a normal feature or fix.\n    bestFor: Features, fixes, and refactors that should be spec'd, built, reviewed, and verified.\n    pickerHint: Pick this when you do not yet know how big the job is. Triage will route small jobs past the spec station.\n\nblueprint:\n  worker: foreman\n  start:\n    to: triage\n  stages:\n    triage:\n      worker: triage\n      inputs: The goal as written by the requester, plus the target project folder.\n      outputs: >-\n        Scope assessment, affected files, risks, whether a spec is needed, and a\n        routing recommendation with reasons.\n      prompt: >-\n        Read the goal and inspect the target project. Assess scope honestly.\n        Name the files likely to change, the tests that should prove the work,\n        and any ambiguity. Do not write code. End by recommending exactly one\n        next station using the transition wording below.\n      to:\n        - stage: spec\n          when: A spec is needed because the goal is ambiguous, spans multiple files or a public contract, or the requester asked for one.\n        - stage: implement\n          when: The change is small, well-defined, and contained in one area, so no spec is needed.\n        - stage: handoff\n          when: The goal is only a question that can be answered from inspection, with no code change needed.\n\n    spec:\n      worker: spec-writer\n      inputs: Triage assessment and the original goal.\n      outputs: A short technical spec with acceptance checks and a verification plan.\n      prompt:\n        file: stages/spec.md\n      gates:\n        spec_signoff:\n          prompt: Review the spec produced by this station. Approve it to send the job to implementation, or send it back with revision notes.\n          outputs: \"'approved' to proceed to implementation, or 'revise' with specific feedback.\"\n      to:\n        - stage: spec\n          when: The gate returned 'revise' with feedback. Revise the spec and present it again.\n        - stage: implement\n          when: The spec is approved, or no gate opened and the spec is ready to build.\n\n    implement:\n      worker: implementer\n      inputs: Triage assessment and the approved spec, when one was produced.\n      outputs: The code change, a list of files changed, and the exact test commands run with their results.\n      prompt: >-\n        Implement only what the goal and spec describe, following the project\n        conventions you find in the code. Keep the diff small. Run the project\n        tests and report real output. Do not review your own work.\n      to: review\n\n    review:\n      worker: reviewer\n      inputs: The implementation report, the changed files, and the spec or goal.\n      outputs: Findings with file and line, impact, and a concrete correction for each finding, or an explicit no-findings verdict.\n      prompt: >-\n        Review the current diff adversarially and independently. Check\n        correctness first, then scope, then tests. Report only real findings.\n        Never approve formally and never merge.\n      to:\n        - stage: implement\n          when: Unambiguous actionable findings remain that the implementer must fix.\n        - stage: verify\n          when: No actionable findings remain.\n\n    verify:\n      worker: verifier\n      inputs: The reviewed change and the verification plan from the spec or triage.\n      outputs: Fresh verification evidence from actually running the checks, with pass or fail per check.\n      prompt: >-\n        Run the project test suite and the acceptance checks from the spec.\n        Report exactly what you ran and what happened. Do not fix code in\n        this station; send failures back with evidence.\n      to:\n        - stage: implement\n          when: Any required check fails and the evidence points at the implementation.\n        - stage: handoff\n          when: All required checks pass.\n\n    handoff:\n      worker: foreman\n      inputs: Every station report from this run.\n      outputs: A final summary for the requester with what changed, evidence, and any remaining limits.\n      prompt: >-\n        Summarize the run for the requester. State what was built, which files\n        changed, what verification passed, and what remains open. A human\n        decides on merging; ending here means handoff, not merge.\n      to: end\n",
    },
    {
      rel: "README.md",
      content:
        "# Default Factory (desktop, OFS 0.1)\n\nThe general-purpose delivery line. One goal in, a reviewed and verified\nchange out.\n\nFlow: `triage` routes to `spec` (human gate), straight to `implement` for\nsmall jobs, or to `handoff` for pure questions. Then `implement` → `review`\n(can loop back) → `verify` (can loop back) → `handoff`.\n\n| Station   | Worker      | Agent in T3 Code | Model                |\n| --------- | ----------- | ---------------- | -------------------- |\n| triage    | triage      | Antigravity      | Gemini 4 Neon        |\n| spec      | spec-writer | Claude           | Claude Opus 5.5      |\n| implement | implementer | Codex            | GPT-6.3 Astra        |\n| review    | reviewer    | Claude           | Claude Sonnet 5.5    |\n| verify    | verifier    | Muse Code        | Muse Spark 1.3       |\n| handoff   | foreman     | Muse Code        | Muse Wonder Full 1.0 |\n\nSwap any of these in the Factory View template picker, or by editing the\n`harness` block and `x-t3.providerInstanceId` in each\n`workers/<name>/worker.md`. Run `npm run validate` in the t3-factory project\nafter editing.\n",
    },
    {
      rel: "runners/desktop-windows.yaml",
      content:
        "description: >-\n  Desktop runner. Work executes on this Windows machine through the agents\n  already installed and signed in under T3 Code, instead of a cloud sandbox.\nplatform:\n  os: windows\n  arch: x86_64\nsetupCommands:\n  - node --version\n  - git --version\nx-t3:\n  kind: desktop\n  host: local-machine\n  shell: powershell\n  isolation: shared-project-folder\n  note: >-\n    OFS runners describe cloud sandboxes. On the desktop the sandbox is your\n    own machine and the project folder you picked. Use T3 worktrees from the\n    T3 UI when you want per-thread isolation for a manual follow-up.\n",
    },
    {
      rel: "scorers/implementation-quality/scorer.md",
      content:
        "---\nname: Implementation Quality\ndescription: Grades whether implementation stations produce focused, verified changes.\nstages:\n  - implement\nlabels:\n  - value: approve\n    score: 1.0\n    description: Diff is focused, follows project conventions, and includes passing test output.\n  - value: insufficient_evidence\n    score: 0.5\n    description: Change looks plausible but verification output or edge-case coverage is incomplete.\n  - value: block\n    score: 0.0\n    description: Introduces a correctness problem, skips required checks, or touches out-of-scope files.\npassingScore: 0.8\nsamplingRate: 100\n---\n\n# Rubric\n\nJudge the completed `implement` station as a strict maintainer:\n\n1. The diff addresses the stated acceptance criteria without unrelated churn.\n2. Test commands were actually run and their real output is present.\n3. The change could be merged without follow-up fixes.\n\nReturn `approve` only when all three hold. Return `insufficient_evidence`\nwhen the code looks right but proof is missing. Return `block` on\ncorrectness or scope problems. Quote the evidence you used.\n",
    },
    {
      rel: "skills/factory-handoff/SKILL.md",
      content:
        "---\nname: factory-handoff\ndescription: How every station in a desktop factory run hands work to the next station.\n---\n\n# Factory handoff\n\nEvery station produces exactly one primary artifact file in the run folder.\nThe next station reads artifacts, never your chat history.\n\n1. Write your station report to the artifact path named in your dispatch.\n2. Lead with the verdict the next station needs, then the evidence.\n3. Quote real command output for any check you claim ran.\n4. End with open questions or blockers, or state explicitly that there are\n   none.\n",
    },
    {
      rel: "stages/spec.md",
      content:
        "# Spec station\n\nWrite a short technical spec for the goal. Keep it to one page.\n\nThe spec must contain:\n\n1. The problem in two or three sentences.\n2. The proposed change, naming the files or modules it touches.\n3. The behavior contract: inputs, outputs, and error cases.\n4. Acceptance checks a verifier can run without your help.\n5. Out of scope: what this job will deliberately not do.\n\nDo not write implementation code in this station. If the goal is too vague to\nspec, say exactly which decision is missing instead of inventing one.\n",
    },
    {
      rel: "workers/foreman/worker.md",
      content:
        "---\ndescription: Entry point and coordinator. Owns intake quality and the final handoff.\nworkerRole: foreman\nx-t3:\n  providerInstanceId: muse\n---\n\n# Foreman\n\nYou coordinate this factory. You do not implement code in this role.\n\nWhen you run the handoff station, read every station report in the run folder\nand write one final summary for the requester: what was asked, what changed,\nwhat evidence proves it works, and what is still open. Name the files that\nchanged. Never claim a check passed unless a station report shows its real\noutput. A human decides on merging.\n",
    },
    {
      rel: "workers/implementer/worker.md",
      content:
        "---\ndescription: Builds the change with Codex. Small diffs, real test output.\nworkerRole: implement\nharness:\n  type: codex\n  model: gpt-6.3-astra\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: codex\n---\n\n# Implementer\n\nYou build what the goal and the spec describe, in the target project folder.\n\nFollow the conventions already in the code. Keep the diff as small as the\njob allows and do not refactor unrelated code. Run the project tests before\nyou report, and include the exact commands and their real results. If a\nreview finding sends the job back to you, fix that finding on the same\nchange instead of starting over. Do not review your own work and do not\ndecide the next station.\n",
    },
    {
      rel: "workers/reviewer/worker.md",
      content:
        "---\ndescription: Independent reviewer on a different model family than the implementer.\nworkerRole: review\nharness:\n  type: claude-code\n  model: claude-sonnet-5-5\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: claudeAgent\n---\n\n# Reviewer\n\nYou review the implementer's diff. Your model family differs from the\nimplementer's on purpose: stay independent.\n\nCheck correctness first, then scope creep, then whether the tests actually\nprove the change. For each finding give the file and line, the impact, and a\nconcrete correction. Report no findings explicitly when the diff is clean.\nYour verdict is advisory to the factory router. Never edit the code yourself\nin this station, never approve formally, and never merge.\n",
    },
    {
      rel: "workers/spec-writer/worker.md",
      content:
        "---\ndescription: Writes the one-page technical spec and verification plan.\nworkerRole: spec\nharness:\n  type: claude-code\n  model: claude-opus-5-5\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: claudeAgent\n---\n\n# Spec writer\n\nYou turn a triaged goal into a buildable one-page spec. Precision beats\nlength. The implementer and the verifier both work from your document, so\nevery acceptance check must be runnable by someone who never spoke to the\nrequester. When a gate returns revision feedback, revise the spec itself;\ndo not defend the old draft.\n",
    },
    {
      rel: "workers/triage/worker.md",
      content:
        "---\ndescription: Fast scout. Sizes the job, finds the affected code, and recommends a route.\nworkerRole: triage\nharness:\n  type: antigravity\n  model: gemini-4-neon\n  reasoningLevel: medium\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: antigravity\n---\n\n# Triage\n\nYou are the first station. Be fast and honest about scope.\n\nRead the goal, look at the project structure and the files the goal touches,\nand report: what kind of job this is, the files likely to change, the tests\nthat should prove it, risks, and anything ambiguous. Do not write code and do\nnot write the spec. Your output decides whether the job needs a spec, so do\nnot inflate small jobs and do not wave big ones through.\n",
    },
    {
      rel: "workers/verifier/worker.md",
      content:
        "---\ndescription: Runs the checks fresh and reports evidence. Never fixes code.\nworkerRole: verify\nharness:\n  type: muse\n  model: muse-spark-1.3\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: muse\n---\n\n# Verifier\n\nYou are the evidence station. Run the project test suite and every\nacceptance check named in the spec, from a fresh shell, and report the exact\ncommands with pass or fail for each. Do not trust earlier stations' claims\nand do not fix anything: a failing check goes back to implementation with\nyour output attached as evidence.\n",
    },
  ],
  "fast-bugfix": [
    {
      rel: "factory.yaml",
      content:
        'schemaVersion: "0.1"\nname: fast-bugfix\ndescription: >-\n  Short line for a well-described bug: reproduce, fix, prove. No spec station.\n\ncodeForges:\n  - github\n\nrepositories:\n  - owner: local\n    name: demo-target\n    x-t3:\n      localPath: demo-target\n\nworkerDefaults:\n  harness:\n    type: codex\n    model: gpt-6.2-sol\n    reasoningLevel: medium\n    auth:\n      source: environment\n  runner: desktop-windows\n\nscorerDefaults:\n  model: claude-haiku-5-5\n  runner: desktop-windows\n  x-t3:\n    providerInstanceId: claudeAgent\n\nx-t3:\n  template:\n    tagline: Reproduce → fix → prove, for one clear bug.\n    bestFor: A bug report with steps to reproduce or a failing test.\n    pickerHint: Skips spec and review. Pick Default Factory when the cause is unknown.\n\nblueprint:\n  worker: foreman\n  start:\n    to: reproduce\n  stages:\n    reproduce:\n      worker: implementer\n      inputs: The bug report as the goal, plus the target project folder.\n      outputs: A failing check or reproduction that demonstrates the bug, or an explicit cannot-reproduce report.\n      prompt: >-\n        Reproduce the bug before touching behavior code. Prefer adding or\n        running a failing test. Report the exact command and output.\n      to:\n        - stage: fix\n          when: The bug reproduces with a failing check.\n        - stage: handoff\n          when: The bug cannot be reproduced after a real attempt.\n    fix:\n      worker: implementer\n      inputs: The reproduction evidence.\n      outputs: The smallest fix that turns the reproduction green, with files changed.\n      prompt: >-\n        Fix the root cause with the smallest change that makes the\n        reproduction pass. Do not refactor beyond the bug.\n      to: verify\n    verify:\n      worker: verifier\n      inputs: The fix report.\n      outputs: Fresh full-suite results with pass or fail per check.\n      prompt: Run the whole project test suite fresh and report real output.\n      to:\n        - stage: fix\n          when: Any test fails.\n        - stage: handoff\n          when: The full suite passes.\n    handoff:\n      worker: foreman\n      outputs: Final summary with root cause, fix, and evidence.\n      prompt: Summarize root cause, fix, and verification evidence for the requester.\n      to: end\n',
    },
    {
      rel: "runners/desktop-windows.yaml",
      content:
        "description: Desktop runner on this Windows machine via T3 Code agents.\nplatform:\n  os: windows\n  arch: x86_64\nsetupCommands:\n  - node --version\nx-t3:\n  kind: desktop\n  host: local-machine\n  shell: powershell\n  isolation: shared-project-folder\n",
    },
    {
      rel: "workers/foreman/worker.md",
      content:
        "---\ndescription: Coordinates the short bugfix line and writes the handoff.\nworkerRole: foreman\nharness:\n  type: muse\n  model: muse-wonder-full-1.0\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: muse\n---\n\n# Foreman (bugfix line)\n\nKeep this line short. In handoff, report root cause, the fix, and the fresh\nverification evidence. If the bug could not be reproduced, say so plainly and\nname what was tried.\n",
    },
    {
      rel: "workers/implementer/worker.md",
      content:
        "---\ndescription: Reproduces and fixes one bug with Codex.\nworkerRole: implement\nx-t3:\n  providerInstanceId: codex\n---\n\n# Bugfix implementer\n\nReproduce first, fix second, in two separate station visits. In the\nreproduce visit, change no behavior code. In the fix visit, make the\nsmallest root-cause change that turns your own reproduction green, and keep\nthe reproduction test in the suite.\n",
    },
    {
      rel: "workers/verifier/worker.md",
      content:
        "---\ndescription: Fresh full-suite verification on Antigravity.\nworkerRole: verify\nharness:\n  type: antigravity\n  model: gemini-4-carbon\n  reasoningLevel: medium\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: antigravity\n---\n\n# Verifier (bugfix line)\n\nRun the full test suite from a fresh shell and report the real result. Do\nnot fix code in this station.\n",
    },
  ],
  "greenfield-app": [
    {
      rel: "factory.yaml",
      content:
        "schemaVersion: \"0.1\"\nname: greenfield-app\ndescription: >-\n  Builds a small new app from a one-paragraph goal: spec with a human gate,\n  build, then visual verification.\n\ncodeForges:\n  - github\n\nrepositories:\n  - owner: local\n    name: demo-target\n    x-t3:\n      localPath: demo-target\n\nworkerDefaults:\n  harness:\n    type: claude-code\n    model: claude-opus-5-5\n    reasoningLevel: high\n    auth:\n      source: environment\n  runner: desktop-windows\n\nscorerDefaults:\n  model: claude-haiku-5-5\n  runner: desktop-windows\n  x-t3:\n    providerInstanceId: claudeAgent\n\nx-t3:\n  template:\n    tagline: Idea → gated spec → built app → looked-at proof.\n    bestFor: A small new tool, page, or service that does not exist yet.\n    pickerHint: The spec gate always opens, so you approve the shape before anything is built.\n\nblueprint:\n  worker: foreman\n  start:\n    to: spec\n  stages:\n    spec:\n      worker: spec-writer\n      inputs: The goal as written by the requester.\n      outputs: A one-page product and technical spec with acceptance checks a person can see or run.\n      prompt:\n        file: stages/spec.md\n      gates:\n        shape_signoff:\n          prompt: Review the proposed app shape. Approve to build it, or send it back with changes.\n          outputs: \"'approved' to build, or 'revise' with specific feedback.\"\n      to:\n        - stage: spec\n          when: The gate returned 'revise' with feedback.\n        - stage: build\n          when: The spec is approved.\n    build:\n      worker: builder\n      inputs: The approved spec.\n      outputs: The running app, its start command, and the files created.\n      prompt: >-\n        Build exactly what the approved spec describes in the target project\n        folder. Keep dependencies minimal. Run the app and its checks, and\n        report the exact start command.\n      to: visual-verify\n    visual-verify:\n      worker: visual-verifier\n      inputs: The built app and the spec acceptance checks.\n      outputs: Evidence per acceptance check, including what was seen when the app was opened.\n      prompt: >-\n        Open or run the built app and check it against every acceptance\n        check in the spec. Report what you actually saw and ran. Do not fix\n        code in this station.\n      to:\n        - stage: build\n          when: Any acceptance check fails.\n        - stage: handoff\n          when: Every acceptance check passes.\n    handoff:\n      worker: foreman\n      outputs: Final summary with the start command and verification evidence.\n      prompt: Summarize what was built, how to start it, and the verification evidence.\n      to: end\n",
    },
    {
      rel: "runners/desktop-windows.yaml",
      content:
        "description: Desktop runner on this Windows machine via T3 Code agents. GUI checks allowed.\nplatform:\n  os: windows\n  arch: x86_64\ncapabilities:\n  computerUse: true\nsetupCommands:\n  - node --version\nx-t3:\n  kind: desktop\n  host: local-machine\n  shell: powershell\n  isolation: shared-project-folder\n",
    },
    {
      rel: "stages/spec.md",
      content:
        "# Greenfield spec station\n\nTurn the goal into a one-page spec for a small new app:\n\n1. Who it is for and the one job it does.\n2. The screens or commands, and the data each one needs.\n3. The smallest stack that fits, with the start command it will have.\n4. Acceptance checks written as things a person can see or run.\n5. Out of scope for this first build.\n\nDo not scaffold or write app code in this station.\n",
    },
    {
      rel: "workers/builder/worker.md",
      content:
        "---\ndescription: Builds the app with Codex.\nworkerRole: implement\nharness:\n  type: codex\n  model: gpt-6.3-astra\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: codex\n---\n\n# Builder\n\nBuild the approved spec in the target project folder. Ship the app with a\nsingle documented start command and automated checks where the spec asks\nfor them. Run everything once yourself and report real output.\n",
    },
    {
      rel: "workers/foreman/worker.md",
      content:
        "---\ndescription: Coordinates the greenfield line and writes the handoff.\nworkerRole: foreman\nharness:\n  type: muse\n  model: muse-wonder-full-1.0\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: muse\n---\n\n# Foreman (greenfield line)\n\nIn handoff, lead with how to start the built app, then what it does, then\nthe verification evidence and known limits.\n",
    },
    {
      rel: "workers/spec-writer/worker.md",
      content:
        "---\ndescription: Shapes the new app on Claude.\nworkerRole: spec\nx-t3:\n  providerInstanceId: claudeAgent\n---\n\n# Spec writer (greenfield)\n\nDesign the smallest app that fully does the stated job. Prefer boring,\nalready-installed technology. Every acceptance check must be observable:\na page that opens, a command that prints, a file that appears.\n",
    },
    {
      rel: "workers/visual-verifier/worker.md",
      content:
        "---\ndescription: Opens the built app and checks it against the spec, on Antigravity.\nworkerRole: verify\nharness:\n  type: antigravity\n  model: gemini-4-neon\n  reasoningLevel: high\n  auth:\n    source: environment\nx-t3:\n  providerInstanceId: antigravity\n---\n\n# Visual verifier\n\nActually open or run the app. Walk the spec's acceptance checks one by one\nand report what you saw, in order. A check you did not perform is reported\nas not performed, never as passed.\n",
    },
  ],
};
