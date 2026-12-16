// Datenbankschema als fortlaufende Migrationen. Nie bestehende Einträge ändern, nur anhängen.
export const MIGRATIONS: string[] = [
  /* 1: Grundmodell */ `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#C96A4A',
    instructions TEXT NOT NULL DEFAULT '',
    coordinator_session_id TEXT,
    coordinator_model TEXT,
    locked_by_device TEXT,
    locked_at TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    location TEXT NOT NULL DEFAULT 'local',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    harness TEXT NOT NULL DEFAULT 'claude-code',
    model TEXT,
    effort TEXT,
    task_kind TEXT,
    worktree_path TEXT,
    branch TEXT,
    session_id TEXT,
    step_text TEXT,
    reminder_at TEXT,
    unread INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX threads_project ON threads(project_id, updated_at);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text',
    content TEXT NOT NULL DEFAULT '',
    meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_chat ON messages(project_id, thread_id, created_at);

  CREATE TABLE checklist_items (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'todo'
  );
  CREATE INDEX checklist_thread ON checklist_items(thread_id, position);

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'choice',
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    recommendation TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    answer TEXT,
    meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX decisions_project ON decisions(project_id, status);

  CREATE TABLE memory_docs (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'memory',
    content TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX memory_docs_slug ON memory_docs(IFNULL(project_id, ''), slug);

  CREATE TABLE memory_versions (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES memory_docs(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX memory_versions_doc ON memory_versions(doc_id, version);

  CREATE TABLE routing_rules (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    task_kind TEXT NOT NULL,
    match TEXT NOT NULL DEFAULT '{}',
    harness TEXT NOT NULL,
    model TEXT,
    effort TEXT,
    fallback TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'user',
    confidence REAL NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    applied_count INTEGER NOT NULL DEFAULT 0,
    overridden_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    label TEXT,
    created_by TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE routing_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    rule TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE TABLE routing_decisions (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_kind TEXT NOT NULL,
    harness TEXT NOT NULL,
    model TEXT,
    rule_id TEXT,
    reason TEXT NOT NULL,
    fallback_used INTEGER NOT NULL DEFAULT 0,
    overridden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX routing_decisions_thread ON routing_decisions(thread_id, created_at);

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    thread_id TEXT,
    type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX events_project ON events(project_id, created_at);
  CREATE INDEX events_type ON events(type, created_at);

  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    hostname TEXT NOT NULL,
    tailscale_ip TEXT,
    os TEXT,
    is_self INTEGER NOT NULL DEFAULT 0,
    online INTEGER NOT NULL DEFAULT 0,
    leitstand_running INTEGER NOT NULL DEFAULT 0,
    last_seen TEXT
  );

  CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `
]
