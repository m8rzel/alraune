// Several accounts per harness (src/main/harness/accounts.ts).
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // threads.account.<id> used to hold two things: the user's choice and the default at the time of the first run. Only
    // choices stay, all other threads follow the default. An entry counts as a choice if there is a trace of one:
    // - the status line "Continues with the account …" for exactly this account, or
    // - it differs from the account of the last run (usually chosen, but not used yet).
    // Known limits: a choice made together with the first switch to a harness left no trace and follows the default now. An
    // automatic entry can look like a choice and stays: after a project account was set or removed, after an account was
    // removed, or for "main" if the thread switched to the main account of the other harness. Both can be changed in the
    // thread, and a changed account is announced there.
    name: 'accounts-1-only-chosen-threads',
    sql: `
  CREATE TEMP TABLE account_choices AS
    SELECT s.key AS key, e.key AS harness, e.value AS account
    FROM settings s, json_each(s.value) e
    WHERE substr(s.key, 1, 16) = 'threads.account.' AND json_valid(s.value)
      AND (
        (substr(s.key, 17), e.value) IN (
          SELECT thread_id, json_extract(meta, '$.account') FROM messages
          WHERE kind = 'status' AND thread_id IS NOT NULL AND instr(meta, '"account"') > 0 AND json_valid(meta)
        )
        OR e.value <> coalesce(
          (SELECT l.value FROM settings r, json_each(r.value) l WHERE r.key = 'threads.lastAccount.' || substr(s.key, 17) AND l.key = e.key),
          'main'
        )
      );
  DELETE FROM settings WHERE substr(key, 1, 16) = 'threads.account.';
  INSERT INTO settings (key, value) SELECT key, json_group_object(harness, account) FROM account_choices GROUP BY key;
  DROP TABLE account_choices;
  `
  }
]
