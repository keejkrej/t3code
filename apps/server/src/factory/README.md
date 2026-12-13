# Factory (Open Factory Spec 0.1 on the desktop)

A software factory inside T3 Code. The user picks a project and a factory
template instead of an agent, prompts the factory with a goal, and supervises
every station, handoff, artifact, and gate on one page. No agent chat needs
to be opened.

## Pieces

- `FactoryDefinition.ts` — loads and validates an OFS 0.1 factory folder
  (`factory.yaml`, workers, blueprint, scorers) against the spec schemas in
  `schemas/`, then resolves each worker to a T3 provider instance and model.
  Desktop bindings live under `x-t3`, which SPEC section 1 reserves for
  runtime extensions; harness auth `environment` means the subscriptions
  already signed in on this machine. When a named model is not in the
  provider's catalogue right now, resolution falls back to the provider's
  first model with a warning instead of dispatching a dead model.
- `FactoryStore.ts` — the factory's own state machine, persisted in SQLite
  (migration 136): runs, stage runs, gates, artifacts, transitions, scores,
  worker sessions, and an append-only event log. Every transition is guarded;
  the event and its projection commit in one transaction, and dispatch intent
  is recorded before any agent call, so a restart resumes instead of losing
  the line. Chat history is never factory state.
- `FactoryExecutor.ts` — drives a run: dispatches stage turns through
  `WorkflowAgents` with idempotency keys, routes on the submitted envelope's
  `when` edges, opens gates for a human, and grades stages with scorers.
  Loops are bounded (step and per-stage visit guards).
- `FactoryService.ts` — the RPC surface (`factory.*` in contracts): template
  seeding/listing/saving, run create/get/cancel, gate answers, artifact
  reads, and the live snapshot stream the web floor renders.

## Templates

Bundled definitions live in `templates/` and seed into the user's
`factories/` folder on first use, so editing a template (in the web
Definition tab, or by an agent editing the same files) never writes into the
app installation. Saves validate before writing and mint an immutable
version; a run pins the version it started with.

## Known limits (v1)

- One gate per stage visit; nested blueprint scopes validate but execute flat.
- Failed stages are recorded with the provider's own message and are not
  auto-retried; recovery re-dispatch is idempotent via dispatch keys.
- Bundled template assets are read relative to the source tree in dev;
  packaging them into the built server bundle is a follow-up.
