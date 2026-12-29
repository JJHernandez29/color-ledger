CREATE TABLE IF NOT EXISTS archive_objects (
  object_key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  etag TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  size INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archive_objects_uploaded_at ON archive_objects(uploaded_at);
CREATE TABLE IF NOT EXISTS device_upload_budget (
  identity_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY(identity_hash,day)
);
CREATE TABLE IF NOT EXISTS shared_shelves (
  token_hash TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_products (
  shelf_hash TEXT NOT NULL REFERENCES shared_shelves(token_hash),
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  revision INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(shelf_hash,id)
);
CREATE INDEX IF NOT EXISTS shared_products_revision ON shared_products(shelf_hash,revision);
