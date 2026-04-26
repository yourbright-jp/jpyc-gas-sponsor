CREATE TABLE IF NOT EXISTS quotes (
  quote_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount TEXT NOT NULL,
  fee TEXT NOT NULL,
  nonce TEXT NOT NULL,
  deadline TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'quoted',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quotes_owner_created_at ON quotes(owner, created_at);
CREATE INDEX IF NOT EXISTS idx_quotes_expires_at ON quotes(expires_at);

CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  tx_hash TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (quote_id) REFERENCES quotes(quote_id)
);

CREATE INDEX IF NOT EXISTS idx_requests_quote_id ON requests(quote_id);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
