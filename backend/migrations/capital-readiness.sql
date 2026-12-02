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
