-- The same bug in the same repository is one issue, whichever user's endpoint reported it.
CREATE TABLE report_groups_new (
  repo         TEXT NOT NULL,                -- owner/name, lower case
  fingerprint  TEXT NOT NULL,
  owner_id     INTEGER NOT NULL,             -- whose endpoint reported it first
  issue_number INTEGER,                      -- NULL while the issue is being created
  title        TEXT NOT NULL,
  count        INTEGER NOT NULL,
  variants     TEXT NOT NULL,                -- JSON {versions: [], environments: []}
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  claimed_at   INTEGER NOT NULL,
  PRIMARY KEY (repo, fingerprint)
);
INSERT OR IGNORE INTO report_groups_new
  SELECT repo, fingerprint, owner_id, issue_number, title, count, variants, first_seen, last_seen, claimed_at
  FROM report_groups WHERE issue_number IS NOT NULL ORDER BY first_seen;
DROP TABLE report_groups;
ALTER TABLE report_groups_new RENAME TO report_groups;
CREATE INDEX report_groups_first_seen ON report_groups(repo, first_seen);
CREATE INDEX report_groups_last_seen ON report_groups(owner_id, last_seen);

-- Reports already handled, so that sending one again changes nothing.
CREATE TABLE seen_reports (
  repo      TEXT NOT NULL,
  report_id TEXT NOT NULL,
  seen_at   INTEGER NOT NULL,
  PRIMARY KEY (repo, report_id)
);
CREATE INDEX seen_reports_seen_at ON seen_reports(seen_at);
