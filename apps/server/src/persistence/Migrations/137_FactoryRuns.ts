import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A factory run's own state: which stage it is in, what each station consumed
// and produced, why it routed the way it did, and what it waits on. Worker
// threads stay ordinary threads; only their ids are kept here, as handles.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE factory_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      factory_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      -- How many saved versions of this factory there have been.
      source_generation INTEGER NOT NULL,
      -- The resolved plan as saved: stages, workers, bindings, scorers.
      definition_json TEXT NOT NULL,
      plan_summary TEXT,
      diagnostics TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (factory_id, content_hash)
    )
  `;
  yield* sql`
    CREATE TABLE factory_runs (
      run_id TEXT PRIMARY KEY,
      factory_id TEXT NOT NULL,
      factory_version_id INTEGER NOT NULL REFERENCES factory_versions (id),
      project_id TEXT,
      project_title TEXT,
      project_path TEXT,
      goal TEXT NOT NULL,
      title TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'composer',
      status TEXT NOT NULL DEFAULT 'draft',
      current_stage TEXT,
      -- The pinned plan with this run's worker overrides applied.
      plan_json TEXT NOT NULL,
      step_count INTEGER NOT NULL DEFAULT 0,
      status_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      ended_at TEXT
    )
  `;
  yield* sql`CREATE INDEX factory_runs_status ON factory_runs (status, updated_at)`;
  yield* sql`
    CREATE TABLE factory_stage_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      stage_name TEXT NOT NULL,
      worker_name TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending',
      binding_json TEXT NOT NULL DEFAULT '{}',
      input_artifact_ids TEXT NOT NULL DEFAULT '[]',
      output_artifact_id TEXT,
      -- The dispatch intent recorded before the agent is called, then its turn.
      dispatch_key TEXT,
      thread_id TEXT,
      turn_id TEXT,
      route_to TEXT,
      route_when TEXT,
      route_decided_by TEXT,
      route_rationale TEXT,
      status_message TEXT,
      error_code TEXT,
      retryable INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      ended_at TEXT
    )
  `;
  yield* sql`CREATE INDEX factory_stage_runs_run ON factory_stage_runs (run_id, id)`;
  yield* sql`CREATE UNIQUE INDEX factory_stage_runs_dispatch ON factory_stage_runs (dispatch_key) WHERE dispatch_key IS NOT NULL`;
  // Artifact bytes live in files under the state directory; this row is their record.
  yield* sql`
    CREATE TABLE factory_artifacts (
      artifact_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      stage_run_id INTEGER REFERENCES factory_stage_runs (id),
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      summary TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX factory_artifacts_run ON factory_artifacts (run_id, created_at)`;
  yield* sql`
    CREATE TABLE factory_transitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      from_stage_run_id INTEGER REFERENCES factory_stage_runs (id),
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      when_text TEXT,
      decided_by TEXT NOT NULL,
      rationale TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE factory_gates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      stage_run_id INTEGER NOT NULL REFERENCES factory_stage_runs (id),
      gate_name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      expected_outputs TEXT NOT NULL,
      when_text TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      material_artifact_id TEXT,
      decision TEXT,
      feedback TEXT,
      decided_by TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    )
  `;
  yield* sql`CREATE INDEX factory_gates_open ON factory_gates (status, created_at)`;
  // One conversation per worker per run, continued across its stages and revisions.
  yield* sql`
    CREATE TABLE factory_worker_sessions (
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      worker_name TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL,
      PRIMARY KEY (run_id, worker_name)
    )
  `;
  yield* sql`
    CREATE TABLE factory_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES factory_runs (run_id),
      stage_run_id INTEGER REFERENCES factory_stage_runs (id),
      scorer_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_flight',
      classification TEXT,
      score REAL,
      passing_score REAL,
      outcome TEXT,
      reason TEXT,
      judge_thread_id TEXT,
      created_at TEXT NOT NULL,
      scored_at TEXT
    )
  `;
  // The append-only trail. Projections above are updated in the same transaction.
  yield* sql`
    CREATE TABLE factory_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT,
      run_seq INTEGER,
      type TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'system',
      stage_run_id INTEGER,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX factory_events_run ON factory_events (run_id, run_seq)`;
});
