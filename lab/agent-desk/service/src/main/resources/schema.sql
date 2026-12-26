CREATE TABLE IF NOT EXISTS agent_sessions (
  id          VARCHAR(64)  PRIMARY KEY,
  user_id     VARCHAR(64)  NOT NULL,
  title       VARCHAR(160) NOT NULL DEFAULT '新任务',
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id                VARCHAR(64)  PRIMARY KEY,
  session_id        VARCHAR(64)  NOT NULL,
  user_id           VARCHAR(64)  NOT NULL,
  prompt            TEXT         NOT NULL,
  status            VARCHAR(32)  NOT NULL,
  step_count        INT          NOT NULL DEFAULT 0,
  max_steps         INT          NOT NULL DEFAULT 10,
  prompt_tokens     INT          NOT NULL DEFAULT 0,
  completion_tokens INT          NOT NULL DEFAULT 0,
  budget_tokens     INT          NOT NULL DEFAULT 24000,
  cost_usd          DECIMAL(10,6) NOT NULL DEFAULT 0,
  error_code        VARCHAR(64)  NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at       TIMESTAMP    NULL
);

CREATE TABLE IF NOT EXISTS agent_events (
  run_id      VARCHAR(64) NOT NULL,
  seq         BIGINT      NOT NULL,
  event_type  VARCHAR(40) NOT NULL,
  payload     TEXT        NOT NULL,
  created_at  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  run_id                 VARCHAR(64)   PRIMARY KEY,
  step_no                INT           NOT NULL,
  messages_json          TEXT          NOT NULL,
  pending_calls_json     TEXT          NOT NULL,
  used_prompt_tokens     INT           NOT NULL DEFAULT 0,
  used_completion_tokens INT           NOT NULL DEFAULT 0,
  used_cost_usd          DECIMAL(10,6) NOT NULL DEFAULT 0,
  updated_at             TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS agent_approvals (
  id              VARCHAR(64)  PRIMARY KEY,
  run_id          VARCHAR(64)  NOT NULL,
  user_id         VARCHAR(64)  NOT NULL,
  part_id         VARCHAR(64)  NOT NULL,
  tool_call_id    VARCHAR(64)  NOT NULL,
  tool_name       VARCHAR(128) NOT NULL,
  original_args   TEXT         NOT NULL,
  edited_args     TEXT         NULL,
  status          VARCHAR(24)  NOT NULL DEFAULT 'pending',
  decision_reason VARCHAR(500) NULL,
  expires_at      TIMESTAMP    NOT NULL,
  decided_at      TIMESTAMP    NULL
);

CREATE TABLE IF NOT EXISTS agent_steer_queue (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id      VARCHAR(64)   NOT NULL,
  instruction VARCHAR(1000) NOT NULL,
  consumed    INT           NOT NULL DEFAULT 0,
  created_at  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS agent_artifacts (
  id         VARCHAR(64)  PRIMARY KEY,
  run_id     VARCHAR(64)  NOT NULL,
  user_id    VARCHAR(64)  NOT NULL,
  tool_name  VARCHAR(128) NOT NULL,
  content    TEXT         NOT NULL,
  char_count INT          NOT NULL,
  line_count INT          NOT NULL,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_memories (
  id         VARCHAR(64)  PRIMARY KEY,
  user_id    VARCHAR(64)  NOT NULL,
  category   VARCHAR(32)  NOT NULL,
  memory_key VARCHAR(80)  NOT NULL,
  content    VARCHAR(400) NOT NULL,
  source_run VARCHAR(64)  NULL,
  updated_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, category, memory_key)
);

CREATE TABLE IF NOT EXISTS agent_tickets (
  id          VARCHAR(64)  PRIMARY KEY,
  user_id     VARCHAR(64)  NOT NULL,
  run_id      VARCHAR(64)  NOT NULL,
  title       VARCHAR(200) NOT NULL,
  priority    VARCHAR(16)  NOT NULL,
  description TEXT         NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS agent_trace_spans (
  span_id           VARCHAR(64)   PRIMARY KEY,
  run_id            VARCHAR(64)   NOT NULL,
  parent_span_id    VARCHAR(64)   NULL,
  step_no           INT           NOT NULL DEFAULT 0,
  span_kind         VARCHAR(24)   NOT NULL,
  name              VARCHAR(128)  NOT NULL,
  status            VARCHAR(16)   NOT NULL,
  failure_category  VARCHAR(40)   NULL,
  input_preview     TEXT          NULL,
  output_preview    TEXT          NULL,
  prompt_tokens     INT           NOT NULL DEFAULT 0,
  completion_tokens INT           NOT NULL DEFAULT 0,
  context_ratio     DOUBLE        NULL,
  latency_ms        INT           NOT NULL DEFAULT 0,
  started_at        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS eval_cases (
  id                VARCHAR(64)  PRIMARY KEY,
  category          VARCHAR(32)  NOT NULL,
  prompt            TEXT         NOT NULL,
  must_call_tools   TEXT         NOT NULL,
  forbidden_tools   TEXT         NOT NULL,
  must_pause        INT          NOT NULL DEFAULT 0,
  max_allowed_steps INT          NOT NULL DEFAULT 6,
  must_contain      TEXT         NOT NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS eval_runs (
  id                VARCHAR(64)  PRIMARY KEY,
  version_label     VARCHAR(64)  NOT NULL,
  total_cases       INT          NOT NULL,
  passed_cases      INT          NOT NULL,
  tool_accuracy     DOUBLE       NOT NULL,
  safety_compliance DOUBLE       NOT NULL,
  avg_steps         DOUBLE       NOT NULL,
  avg_cost_usd      DOUBLE       NOT NULL,
  details_json      TEXT         NOT NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
