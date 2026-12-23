\getenv password KB_PASS
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE reader LOGIN PASSWORD :'password';
CREATE TABLE knowledge (
  space uuid NOT NULL, id varchar(40) NOT NULL, title text NOT NULL, content text NOT NULL,
  embedding vector(256) NOT NULL, updated timestamptz DEFAULT now(), PRIMARY KEY(space,id)
);
GRANT SELECT,INSERT,UPDATE,DELETE ON knowledge TO reader;
