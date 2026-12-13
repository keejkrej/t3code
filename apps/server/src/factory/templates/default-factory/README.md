# Default Factory (desktop, OFS 0.1)

The general-purpose delivery line. One goal in, a reviewed and verified
change out.

Flow: `triage` routes to `spec` (human gate), straight to `implement` for
small jobs, or to `handoff` for pure questions. Then `implement` → `review`
(can loop back) → `verify` (can loop back) → `handoff`.

| Station   | Worker      | Agent in T3 Code | Model                |
| --------- | ----------- | ---------------- | -------------------- |
| triage    | triage      | Antigravity      | Gemini 4 Neon        |
| spec      | spec-writer | Claude           | Claude Opus 5.5      |
| implement | implementer | Codex            | GPT-6.3 Astra        |
| review    | reviewer    | Claude           | Claude Sonnet 5.5    |
| verify    | verifier    | Muse Code        | Muse Spark 1.3       |
| handoff   | foreman     | Muse Code        | Muse Wonder Full 1.0 |

Swap any of these in the Factory View template picker, or by editing the
`harness` block and `x-t3.providerInstanceId` in each
`workers/<name>/worker.md`. Run `npm run validate` in the t3-factory project
after editing.
