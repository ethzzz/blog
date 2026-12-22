CREATE TABLE IF NOT EXISTS revisions (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  owner CHAR(36) NOT NULL,
  title VARCHAR(60) NOT NULL,
  graph JSON NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  INDEX revision_owner (owner, id)
);
CREATE TABLE IF NOT EXISTS executions (
  id CHAR(36) PRIMARY KEY,
  owner CHAR(36) NOT NULL,
  revision BIGINT NOT NULL,
  payload TEXT NOT NULL,
  state VARCHAR(16) NOT NULL,
  steps JSON NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  INDEX run_owner (owner, created),
  FOREIGN KEY (revision) REFERENCES revisions(id) ON DELETE CASCADE
);
