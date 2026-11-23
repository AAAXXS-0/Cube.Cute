CREATE TABLE expression_checks (
    learner_id text NOT NULL REFERENCES learners(id),
    record_id text NOT NULL,
    record_revision integer NOT NULL CHECK (record_revision > 0),
    job_id text NOT NULL UNIQUE REFERENCES jobs(id),
    PRIMARY KEY (learner_id, record_id, record_revision)
);

INSERT INTO expression_checks (learner_id, record_id, record_revision, job_id)
SELECT DISTINCT ON (learner_id, input->'record'->>'id', (input->'record'->>'revision')::integer)
    learner_id, input->'record'->>'id', (input->'record'->>'revision')::integer, id
FROM jobs
WHERE kind = 'teacher_message' AND input->>'intent' = 'check'
  AND input->'record'->>'kind' IN ('note', 'explanation', 'exercise')
ORDER BY learner_id, input->'record'->>'id', (input->'record'->>'revision')::integer, created_at, id;

CREATE TABLE learning_feedback (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    id text NOT NULL,
    target_record_id text NOT NULL,
    target_record_revision integer NOT NULL CHECK (target_record_revision > 0),
    resolution jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX learning_feedback_by_record ON learning_feedback (learner_id, target_record_id, target_record_revision);
CREATE INDEX learning_feedback_by_node ON learning_feedback (learner_id, node_id, created_at DESC);

CREATE TABLE learning_evidence (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    target_node_id text NOT NULL,
    target_node_revision integer NOT NULL CHECK (target_node_revision > 0),
    objective_id text NOT NULL,
    record_id text NOT NULL,
    record_node_id text NOT NULL,
    record_revision integer NOT NULL CHECK (record_revision > 0),
    document jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    UNIQUE (learner_id, target_node_id, target_node_revision, objective_id, record_id, record_revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX learning_evidence_by_target ON learning_evidence (learner_id, target_node_id, created_at DESC);
CREATE INDEX learning_evidence_by_record ON learning_evidence (learner_id, record_node_id, created_at DESC);
