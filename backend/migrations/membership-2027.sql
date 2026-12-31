CREATE TABLE IF NOT EXISTS membership_2027_applications (
 id TEXT PRIMARY KEY,
 member_application_id BIGINT NOT NULL UNIQUE REFERENCES member_applications(id),
 access_token_hash TEXT NOT NULL UNIQUE,
 full_name TEXT NOT NULL,
 phone TEXT NOT NULL,
 email TEXT NOT NULL,
 date_of_birth TEXT NOT NULL,
 gender TEXT NOT NULL,
 address TEXT NOT NULL,
 state TEXT NOT NULL,
 lga TEXT NOT NULL,
 occupation TEXT NOT NULL,
 next_of_kin_name TEXT NOT NULL,
 next_of_kin_phone TEXT NOT NULL,
 membership_tier TEXT NOT NULL CHECK(membership_tier IN ('STANDARD','SILVER','GOLD','DIAMOND')),
 registration_fee_ngn INTEGER NOT NULL,
 monthly_dues_ngn INTEGER NOT NULL DEFAULT 5000,
 monthly_dues_start_date TEXT,
 nin_number_enc TEXT NOT NULL,
 nin_front_enc TEXT NOT NULL,
 nin_back_enc TEXT NOT NULL,
 nin_front_mime TEXT NOT NULL,
 nin_back_mime TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'NIN_REVIEW',
 nin_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
 payment_reference TEXT,
 payment_date TEXT,
 payment_amount_ngn INTEGER,
 payment_status TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
 payment_confirmed_by INTEGER,
 payment_confirmed_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS membership_2027_created_idx ON membership_2027_applications(created_at);
CREATE TABLE IF NOT EXISTS membership_2027_private_links (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL REFERENCES membership_2027_applications(id),
 token_hash TEXT NOT NULL UNIQUE,
 form_type TEXT NOT NULL CHECK(form_type IN ('POS','GUARANTOR')),
 slot INTEGER,
 status TEXT NOT NULL DEFAULT 'PENDING',
 created_at TEXT NOT NULL,
 completed_at TEXT
);
CREATE TABLE IF NOT EXISTS membership_2027_guarantors (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL REFERENCES membership_2027_applications(id),
 slot INTEGER NOT NULL,
 full_name TEXT NOT NULL,
 phone TEXT NOT NULL,
 email TEXT,
 address TEXT NOT NULL,
 occupation TEXT NOT NULL,
 relationship TEXT NOT NULL,
 consent INTEGER NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(application_id, slot)
);
CREATE TABLE IF NOT EXISTS membership_2027_pos_applications (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL UNIQUE REFERENCES membership_2027_applications(id),
 bvn_enc TEXT NOT NULL,
 business_name TEXT NOT NULL,
 business_address TEXT NOT NULL,
 daily_transaction_target_ngn INTEGER NOT NULL,
 submitted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS membership_2027_dues (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL REFERENCES membership_2027_applications(id),
 period TEXT NOT NULL,
 amount_ngn INTEGER NOT NULL,
 payment_reference TEXT NOT NULL,
 payment_date TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'AWAITING_CONFIRMATION',
 confirmed_by INTEGER,
 confirmed_at TEXT,
 created_at TEXT NOT NULL,
 UNIQUE(application_id,period)
);
