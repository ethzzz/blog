\getenv reader READER_PASS
\getenv appkey META_PASS
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE analyst LOGIN PASSWORD :'reader';
CREATE ROLE prism LOGIN PASSWORD :'appkey';
CREATE TABLE sales (
 id bigint PRIMARY KEY, paid_day date NOT NULL, region text NOT NULL, city text NOT NULL,
 category text NOT NULL, channel text NOT NULL, amount_cents int NOT NULL, refunded smallint NOT NULL
);
COPY sales FROM '/sample/outlet.csv' WITH (FORMAT csv,HEADER true);
CREATE INDEX ix_day ON sales(paid_day);
GRANT SELECT ON sales TO analyst;
CREATE TABLE dictionary (id text PRIMARY KEY, description text NOT NULL, embedding vector(256) NOT NULL);
CREATE TABLE audit (id uuid PRIMARY KEY, owner uuid NOT NULL, source text NOT NULL,
 question text NOT NULL, plan jsonb, state text NOT NULL, elapsed bigint NOT NULL,
 created timestamptz DEFAULT now());
CREATE INDEX audit_recent ON audit(owner,created DESC);
CREATE TABLE digest (source text PRIMARY KEY, report jsonb NOT NULL, generated timestamptz NOT NULL);
GRANT SELECT,INSERT,UPDATE,DELETE ON dictionary,audit,digest TO prism;
