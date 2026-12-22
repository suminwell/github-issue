-- One endpoint per GitHub user; the repository is a parameter of each report.
DROP TABLE report_groups;
DROP TABLE projects;

CREATE TABLE users (
  id         INTEGER PRIMARY KEY,            -- GitHub user id
  login      TEXT NOT NULL,
  public_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- A phone approved the QR code of a browser. Removed when that browser picks it up.
CREATE TABLE logins (
  id         TEXT PRIMARY KEY,               -- hash of the browser's secret
  user_id    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE report_groups (
  owner_id     INTEGER NOT NULL,
  repo         TEXT NOT NULL,                -- owner/name, lower case
  fingerprint  TEXT NOT NULL,
  issue_number INTEGER,                      -- NULL while the issue is being created
  title        TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 1,
  variants     TEXT NOT NULL,                -- JSON {versions: [], environments: []}
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  claimed_at   INTEGER NOT NULL,
  synced_at    INTEGER NOT NULL,
  PRIMARY KEY (owner_id, repo, fingerprint)
);
CREATE INDEX report_groups_first_seen ON report_groups(owner_id, repo, first_seen);
CREATE INDEX report_groups_last_seen ON report_groups(owner_id, last_seen);
