-- Schema of the main instance's database on the machine where the refonte was started, without data. [SPEC-DEV-4]
-- Produced on 2026-12-20: `sqlite3 -readonly ~/.cerebro/cerebro.db ".schema --nosys"`. It keeps the column order and the
-- SQL text that the successive migrations left in that database, which a fresh database does not have.

CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      , color TEXT, sort_order INTEGER NOT NULL DEFAULT 0, workspace_mode TEXT NOT NULL DEFAULT 'isolated' CHECK (workspace_mode IN ('isolated','shared')), session_defaults TEXT, commit_settings TEXT, resolution_settings TEXT, council_settings TEXT, regenerable_paths TEXT, auto_push INTEGER NOT NULL DEFAULT 0, slack_settings TEXT, pinned INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0, extension_ids TEXT);
CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('todo', 'started', 'done')),
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        source_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      , epic_id TEXT REFERENCES epics(id) ON DELETE SET NULL, execution TEXT NOT NULL DEFAULT '{"type":"llm"}', due_date TEXT, origin_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL);
CREATE INDEX tasks_project_id ON tasks(project_id);
CREATE TABLE task_dependencies (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, depends_on_id)
      );
CREATE INDEX task_dependencies_depends_on_id ON task_dependencies(depends_on_id);
CREATE TABLE epics (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      , due_date TEXT, origin_epic_id TEXT REFERENCES epics(id) ON DELETE SET NULL);
CREATE INDEX epics_project_id ON epics(project_id);
CREATE INDEX tasks_epic_id ON tasks(epic_id);
CREATE TABLE review_reports (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, digest TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, epic_id TEXT, finding_count INTEGER NOT NULL DEFAULT 0, UNIQUE(session_id,digest));
CREATE TABLE finding_imports (report_id TEXT NOT NULL, finding_id TEXT NOT NULL, task_id TEXT NOT NULL, PRIMARY KEY(report_id,finding_id));
CREATE TABLE worktree_inventory (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE worktree_operations (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE session_workspaces (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE project_commands (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE operation_results (id TEXT PRIMARY KEY, data TEXT NOT NULL, finished_at GENERATED ALWAYS AS (json_extract(data,'$.finishedAt')) VIRTUAL, project_id GENERATED ALWAYS AS (json_extract(data,'$.projectId')) VIRTUAL);
CREATE TABLE command_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL, status GENERATED ALWAYS AS (json_extract(data,'$.status')) VIRTUAL, finished_at GENERATED ALWAYS AS (json_extract(data,'$.finishedAt')) VIRTUAL);
CREATE TABLE automatic_commits (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE automatic_commit_requests (id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, scope TEXT NOT NULL, push INTEGER NOT NULL);
CREATE TABLE session_tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'blocked', 'done', 'cancelled')),
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      , sort_order INTEGER NOT NULL DEFAULT 0);
CREATE INDEX session_tasks_session_id ON session_tasks(session_id);
CREATE TABLE epic_workspaces (epic_id TEXT PRIMARY KEY REFERENCES epics(id) ON DELETE CASCADE, data TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0);
CREATE TABLE settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE council_runs (id TEXT PRIMARY KEY, project_id TEXT, data TEXT NOT NULL);
CREATE TABLE personas (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0, created_at INTEGER, updated_at INTEGER, needs TEXT NOT NULL DEFAULT '[]');
CREATE TABLE table_versions (name TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TRIGGER session_workspaces_inserted AFTER INSERT ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
CREATE TRIGGER session_workspaces_updated AFTER UPDATE ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
CREATE TRIGGER session_workspaces_deleted AFTER DELETE ON session_workspaces
        BEGIN UPDATE table_versions SET version = version + 1 WHERE name = 'session_workspaces'; END;
CREATE TABLE "notification_turns" (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, ended_at INTEGER, custom_at INTEGER, relayed_at INTEGER, automatic_at INTEGER, automatic_status TEXT);
CREATE TABLE "epic_runs" (id TEXT PRIMARY KEY, epic_id TEXT NOT NULL REFERENCES epics(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE INDEX epic_runs_epic_id ON epic_runs(epic_id);
CREATE INDEX command_runs_task_id ON command_runs(task_id);
CREATE INDEX command_runs_status ON command_runs(status);
CREATE INDEX command_runs_finished_at ON command_runs(finished_at);
CREATE INDEX operation_results_finished_at ON operation_results(finished_at);
CREATE INDEX operation_results_project_id ON operation_results(project_id);
CREATE UNIQUE INDEX projects_pinned ON projects(pinned) WHERE pinned = 1;
CREATE TABLE todos (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE global_epics (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, due_date TEXT);
CREATE TABLE global_tasks (id TEXT PRIMARY KEY, text TEXT NOT NULL, epic_id TEXT REFERENCES global_epics(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, due_date TEXT);
CREATE INDEX global_tasks_epic_id ON global_tasks(epic_id);
CREATE TABLE "sessions" (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent TEXT NOT NULL CHECK (agent IN ('claude', 'codex', 'grok', 'gemini')),
        mode TEXT NOT NULL CHECK (mode IN ('default', 'auto', 'acceptEdits', 'plan', 'bypass')),
        prompt TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'waiting', 'idle', 'exited')),
        attention INTEGER NOT NULL DEFAULT 0,
        attention_reason TEXT,
        agent_session_id TEXT,
        exit_code INTEGER,
        hook_token TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      , model TEXT, effort TEXT, protected INTEGER NOT NULL DEFAULT 0, epic_id TEXT, epic_title TEXT, pinned INTEGER NOT NULL DEFAULT 0, attention_detail TEXT, extension_ids TEXT, claude_options TEXT, claude_account TEXT);
CREATE INDEX sessions_project_id ON sessions(project_id);
CREATE INDEX sessions_updated_at ON sessions(updated_at DESC);
CREATE UNIQUE INDEX sessions_pinned_project ON sessions(project_id) WHERE pinned = 1;
CREATE TABLE extensions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      config TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
