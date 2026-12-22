CREATE TABLE projects (
  id              TEXT PRIMARY KEY,
  public_key      TEXT NOT NULL UNIQUE,
  owner_id        INTEGER NOT NULL,          -- GitHub user id that manages the project
  name            TEXT NOT NULL,
  repo            TEXT NOT NULL,             -- owner/name
  installation_id INTEGER NOT NULL,
  title_template  TEXT NOT NULL,
  labels          TEXT NOT NULL,             -- JSON array
  daily_limit     INTEGER NOT NULL,          -- new issues per rolling 24h
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL
);
CREATE INDEX projects_owner ON projects(owner_id);

CREATE TABLE report_groups (
  project_id   TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  issue_number INTEGER,                      -- NULL while the issue is being created
  title        TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 1,
  variants     TEXT NOT NULL,                -- JSON {versions: [], environments: []}
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  claimed_at   INTEGER NOT NULL,
  synced_at    INTEGER NOT NULL,
  PRIMARY KEY (project_id, fingerprint)
);
CREATE INDEX report_groups_first_seen ON report_groups(project_id, first_seen);
