-- Anvil core: projects, requirements, builds (event-sourced), virtual repository, sandbox runs, verification, previews, exports.

CREATE TABLE projects (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  stack_profile text NOT NULL DEFAULT 'next_ts' CHECK (stack_profile IN ('next_ts','fastapi')),
  spec_text text NOT NULL DEFAULT '',
  spec_version int NOT NULL DEFAULT 1,
  intake_status text NOT NULL DEFAULT 'new' CHECK (intake_status IN ('new','questions','ready')),
  default_branch text NOT NULL DEFAULT 'main',
  repo_id text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (workspace_id, slug)
);

CREATE TABLE project_documents (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  mime text NOT NULL,
  size int NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intake_questions (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key text NOT NULL,
  prompt text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]',
  answer text,
  position int NOT NULL,
  UNIQUE (project_id, key)
);

CREATE TABLE requirement_sets (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version int NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded')),
  spec_hash text NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}',
  note text NOT NULL DEFAULT '',
  created_by text,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version)
);

CREATE TABLE requirements (
  id text PRIMARY KEY,
  set_id text NOT NULL REFERENCES requirement_sets(id) ON DELETE CASCADE,
  ref text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('story','constraint','nfr','non_goal')),
  statement text NOT NULL,
  acceptance jsonb NOT NULL DEFAULT '[]',
  priority int NOT NULL DEFAULT 2,
  position int NOT NULL DEFAULT 0,
  UNIQUE (set_id, ref)
);

CREATE TABLE architecture_decisions (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  build_id text,
  key text NOT NULL,
  value text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded')),
  supersedes text,
  set_by text NOT NULL DEFAULT 'architect',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX decisions_project_idx ON architecture_decisions (project_id, key) WHERE status='active';

CREATE TABLE repos (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE
);
ALTER TABLE projects ADD CONSTRAINT projects_repo_fk FOREIGN KEY (repo_id) REFERENCES repos(id) DEFERRABLE INITIALLY DEFERRED;

-- Content-addressed objects. The hash namespace includes the repo id, so identical content in two tenants is stored twice
-- and its existence cannot be probed across tenants.
CREATE TABLE repo_objects (
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  hash text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('blob','tree')),
  size int NOT NULL,
  content text NOT NULL,
  PRIMARY KEY (repo_id, hash)
);

CREATE TABLE commits (
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  hash text NOT NULL,
  tree_hash text NOT NULL,
  parents text[] NOT NULL DEFAULT '{}',
  message text NOT NULL,
  author_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo_id, hash)
);
CREATE INDEX commits_created_idx ON commits (repo_id, created_at DESC);

CREATE TABLE refs (
  repo_id text NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  name text NOT NULL,
  commit_hash text NOT NULL,
  version int NOT NULL DEFAULT 1,
  PRIMARY KEY (repo_id, name)
);

CREATE TABLE builds (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requirement_set_id text NOT NULL REFERENCES requirement_sets(id),
  number int NOT NULL,
  status text NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','building','assembling','verifying','repairing','succeeded','partial','failed','cancelled','budget_exceeded')),
  plan_state text NOT NULL DEFAULT 'pending' CHECK (plan_state IN ('pending','awaiting_approval','approved','rejected')),
  require_plan_approval boolean NOT NULL DEFAULT true,
  scenario text NOT NULL DEFAULT 'realistic' CHECK (scenario IN ('clean','realistic')),
  stack_profile text NOT NULL,
  budgets jsonb NOT NULL DEFAULT '{}',
  spent_tokens bigint NOT NULL DEFAULT 0,
  spent_cost_micros bigint NOT NULL DEFAULT 0,
  sandbox_seconds int NOT NULL DEFAULT 0,
  base_commit text,
  head_commit text,
  paused boolean NOT NULL DEFAULT false,
  cancel_reason text,
  repair_cycles int NOT NULL DEFAULT 0,
  parent_build_id text,
  lease_owner text,
  lease_epoch int NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  last_seq int NOT NULL DEFAULT 0,
  engine_version text NOT NULL DEFAULT '1',
  result jsonb,
  started_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (project_id, number)
);
CREATE INDEX builds_project_idx ON builds (project_id, created_at DESC);
CREATE INDEX builds_active_idx ON builds (status) WHERE status IN ('planning','building','assembling','verifying','repairing');

CREATE TABLE build_events (
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  seq int NOT NULL,
  type text NOT NULL,
  task_id text,
  agent_ref text,
  category text,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (build_id, seq)
);

CREATE TABLE build_commands (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('pause','resume','cancel','approve_plan','reject_plan','edit_decision','edit_task','remove_task','human_decision')),
  payload jsonb NOT NULL DEFAULT '{}',
  issued_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz
);
CREATE INDEX build_commands_pending_idx ON build_commands (build_id) WHERE consumed_at IS NULL;

CREATE TABLE tasks (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  key text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('architecture','backend','frontend','data','tests','config','merge','repair')),
  owner_agent text NOT NULL,
  status text NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked','ready','running','in_review','done','failed','removed','cancelled')),
  blocked_by text[] NOT NULL DEFAULT '{}',
  acceptance jsonb NOT NULL DEFAULT '[]',
  requirement_refs text[] NOT NULL DEFAULT '{}',
  decision_keys text[] NOT NULL DEFAULT '{}',
  allowed_paths text[] NOT NULL DEFAULT '{}',
  params jsonb NOT NULL DEFAULT '{}',
  estimate_tokens int NOT NULL DEFAULT 2000,
  attempt int NOT NULL DEFAULT 0,
  round int NOT NULL DEFAULT 0,
  carried boolean NOT NULL DEFAULT false,
  failure text,
  position int NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (build_id, key)
);
CREATE INDEX tasks_build_idx ON tasks (build_id, status);
CREATE INDEX tasks_req_idx ON tasks USING gin (requirement_refs);

CREATE TABLE change_sets (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  base_commit text NOT NULL,
  result_commit text,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','in_review','approved','rejected','merged','stale','superseded')),
  summary text NOT NULL DEFAULT '',
  files_changed int NOT NULL DEFAULT 0,
  additions int NOT NULL DEFAULT 0,
  deletions int NOT NULL DEFAULT 0,
  round int NOT NULL DEFAULT 1,
  author_agent text NOT NULL,
  dependencies_added jsonb NOT NULL DEFAULT '[]',
  human_decision text,
  decided_by text,
  conflict jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_sets_task_idx ON change_sets (task_id, round);
CREATE INDEX change_sets_build_idx ON change_sets (build_id, created_at);

CREATE TABLE change_set_files (
  change_set_id text NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
  path text NOT NULL,
  op text NOT NULL CHECK (op IN ('add','modify','delete')),
  old_blob text,
  new_blob text,
  PRIMARY KEY (change_set_id, path)
);

CREATE TABLE reviews (
  id text PRIMARY KEY,
  change_set_id text NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
  reviewer_agent text NOT NULL,
  prompt_hash text NOT NULL,
  round int NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('approve','request_changes','reject')),
  findings jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reviews_cs_idx ON reviews (change_set_id, round);

CREATE TABLE sandbox_runs (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify','repair_probe','preview')),
  commit_hash text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('starting','running','passed','failed','inconclusive','cancelled')),
  backend text NOT NULL DEFAULT 'local-process',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  exit_code int,
  kill_reason text,
  resources jsonb NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX sandbox_one_verify_idx ON sandbox_runs (build_id, purpose) WHERE status IN ('starting','running') AND purpose='verify';

CREATE TABLE verification_checks (
  id text PRIMARY KEY,
  sandbox_run_id text NOT NULL REFERENCES sandbox_runs(id) ON DELETE CASCADE,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name IN ('install','typecheck','lint','sast','test','build','boot','smoke')),
  status text NOT NULL CHECK (status IN ('passed','failed','skipped','inconclusive')),
  duration_ms int NOT NULL DEFAULT 0,
  output text NOT NULL DEFAULT '',
  summary jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checks_run_idx ON verification_checks (sandbox_run_id);

CREATE TABLE test_results (
  id text PRIMARY KEY,
  check_id text NOT NULL REFERENCES verification_checks(id) ON DELETE CASCADE,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed','failed','skipped')),
  message text NOT NULL DEFAULT '',
  requirement_ref text
);
CREATE INDEX test_results_req_idx ON test_results (requirement_ref);

CREATE TABLE previews (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'starting' CHECK (status IN ('starting','running','stopped','expired','failed')),
  port int,
  pid int,
  token_hash text,
  share_expires_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE github_connections (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_login text NOT NULL,
  connected_by text REFERENCES users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE exports (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('zip','github')),
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('pending_review','ready','rejected','expired','failed')),
  commit_hash text NOT NULL,
  target jsonb NOT NULL DEFAULT '{}',
  result jsonb,
  archive bytea,
  requested_by text,
  reviewed_by text,
  review_comment text,
  human_accepted_by text,
  human_accepted_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exports_ws_idx ON exports (workspace_id, created_at DESC);

CREATE TABLE llm_calls (
  id text PRIMARY KEY,
  build_id text NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  task_id text,
  agent_ref text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_hash text NOT NULL,
  tokens_in int NOT NULL,
  tokens_out int NOT NULL,
  cost_micros bigint NOT NULL,
  outcome text NOT NULL DEFAULT 'ok',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX llm_calls_build_idx ON llm_calls (build_id);

CREATE TABLE usage_counters (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  period text NOT NULL,
  builds int NOT NULL DEFAULT 0,
  tokens bigint NOT NULL DEFAULT 0,
  sandbox_seconds int NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, period)
);

ALTER TABLE api_keys ADD CONSTRAINT api_keys_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

-- Append-only guarantees: repo objects, reviews and build events never change.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501'; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER repo_objects_immutable BEFORE UPDATE ON repo_objects FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER reviews_immutable BEFORE UPDATE ON reviews FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER build_events_immutable BEFORE UPDATE ON build_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
