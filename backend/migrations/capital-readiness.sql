CREATE TABLE IF NOT EXISTS capital_readiness_invites (
  id __INT__ PRIMARY KEY REFERENCES members(id),
  code TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS capital_readiness_interest (
  id __INT__ PRIMARY KEY REFERENCES members(id),
  referrer_id __INT__ REFERENCES members(id),
  status TEXT NOT NULL CHECK (status IN ('REGISTERED', 'WITHDRAWN')),
  notice_version TEXT NOT NULL,
  created_ms __INT__ NOT NULL,
  updated_ms __INT__ NOT NULL,
  CHECK (referrer_id IS NULL OR referrer_id <> id)
);

CREATE INDEX IF NOT EXISTS capital_readiness_referrer_status
  ON capital_readiness_interest(referrer_id, status);

CREATE TABLE IF NOT EXISTS capital_readiness_preferences (
  member_id __INT__ NOT NULL REFERENCES capital_readiness_interest(id),
  programme TEXT NOT NULL CHECK (programme IN ('equipment', 'market-access', 'business-growth')),
  created_ms __INT__ NOT NULL,
  PRIMARY KEY (member_id, programme)
);

CREATE TABLE IF NOT EXISTS capital_readiness_placement_sequence (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_position __INT__ NOT NULL CHECK (last_position >= 0)
);

INSERT INTO capital_readiness_placement_sequence (id, last_position)
VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS capital_readiness_placements (
  model TEXT NOT NULL CHECK (model IN ('unilevel', 'binary', 'matrix', 'global')),
  id __INT__ NOT NULL REFERENCES capital_readiness_interest(id),
  ordinal __INT__ NOT NULL CHECK (ordinal > 0),
  parent_id __INT__,
  parent_ordinal __INT__,
  branch __INT__,
  PRIMARY KEY (model, id),
  UNIQUE (model, ordinal),
  UNIQUE (model, id, ordinal),
  UNIQUE (model, parent_id, branch),
  FOREIGN KEY (model, parent_id, parent_ordinal)
    REFERENCES capital_readiness_placements(model, id, ordinal),
  CHECK (
    (parent_id IS NULL AND parent_ordinal IS NULL AND branch IS NULL)
    OR
    (model <> 'global' AND parent_id IS NOT NULL AND parent_ordinal IS NOT NULL
      AND parent_id <> id AND parent_ordinal < ordinal AND branch IS NOT NULL
      AND branch BETWEEN 1 AND CASE WHEN model = 'binary' THEN 2 WHEN model = 'matrix' THEN 3 ELSE ordinal END)
  )
);
