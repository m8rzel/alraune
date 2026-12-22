// Migrations for project tools (pinned files). Only append, never change an entry.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // Pinned files per project: path relative to the project folder (checked via realpath), moves along on a device switch.
    name: 'projects-1-pins',
    sql: `
      CREATE TABLE IF NOT EXISTS project_pins (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, path)
      );
    `
  },
  {
    // Coordinator per project with freely selectable harness and effort. Until now it was fixed to Claude Code: whoever had
    // already set a coordinator model keeps Claude Code; all others follow the global default (NULL).
    name: 'projects-2-coordinator-harness',
    sql: `
      ALTER TABLE projects ADD COLUMN coordinator_harness TEXT;
      ALTER TABLE projects ADD COLUMN coordinator_effort TEXT;
      UPDATE projects SET coordinator_harness = 'claude-code' WHERE coordinator_model IS NOT NULL;
    `
  },
  {
    // Lock per thread: chats without a project move to another device individually (projects are locked as a whole).
    name: 'projects-3-thread-lock',
    sql: `
      ALTER TABLE threads ADD COLUMN locked_by_device TEXT;
      ALTER TABLE threads ADD COLUMN locked_at TEXT;
    `
  },
  {
    // From now on updated_at means "last activity". Until now opening (read) also set it: derive it from the last
    // message (without a message the value stays); projects by their last message (index project_id first).
    name: 'projects-4-activity-order',
    sql: `
      UPDATE threads SET updated_at = (SELECT MAX(m.created_at) FROM messages m WHERE m.project_id = threads.project_id AND m.thread_id = threads.id)
        WHERE EXISTS (SELECT 1 FROM messages m WHERE m.project_id = threads.project_id AND m.thread_id = threads.id);
      UPDATE projects SET updated_at = MAX(created_at, COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.project_id = projects.id), created_at))
        WHERE EXISTS (SELECT 1 FROM messages m WHERE m.project_id = projects.id);
    `
  },
  {
    // Deleted threads: sync must not recreate them (and their messages) from another device's log.
    name: 'projects-5-deleted-threads',
    sql: `
      CREATE TABLE IF NOT EXISTS deleted_threads (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        deleted_at TEXT NOT NULL
      );
    `
  },
  {
    // Deleted own messages: like deleted_threads, so that sync does not recreate them.
    name: 'projects-6-deleted-messages',
    sql: `
      CREATE TABLE IF NOT EXISTS deleted_messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        deleted_at TEXT NOT NULL
      );
    `
  }
]
