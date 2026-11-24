CREATE TABLE exam_definitions (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    preview_revision integer NOT NULL CHECK (preview_revision > 0),
    question_set_revision integer NOT NULL CHECK (question_set_revision > 0),
    preview jsonb NOT NULL,
    items jsonb NOT NULL,
    PRIMARY KEY (learner_id, node_id, preview_revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE exam_attempts (
    id text PRIMARY KEY,
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    preview_revision integer NOT NULL,
    question_set_revision integer NOT NULL,
    preview jsonb NOT NULL,
    items jsonb NOT NULL,
    started_at timestamptz NOT NULL,
    deadline_at timestamptz NOT NULL CHECK (deadline_at > started_at),
    status text NOT NULL CHECK (status IN ('active', 'submitted', 'expired')),
    submitted_at timestamptz,
    official_answers jsonb,
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id),
    FOREIGN KEY (learner_id, node_id, preview_revision) REFERENCES exam_definitions(learner_id, node_id, preview_revision),
    CHECK ((status = 'active' AND submitted_at IS NULL AND official_answers IS NULL)
        OR (status <> 'active' AND submitted_at IS NOT NULL AND official_answers IS NOT NULL)),
    CHECK (submitted_at IS NULL OR submitted_at <= deadline_at)
);
CREATE UNIQUE INDEX exam_attempt_one_active ON exam_attempts (learner_id) WHERE status = 'active';
CREATE INDEX exam_attempts_due ON exam_attempts (deadline_at, id) WHERE status = 'active';

CREATE TABLE exam_answer_revisions (
    attempt_id text NOT NULL REFERENCES exam_attempts(id),
    item_id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    item_revision integer NOT NULL CHECK (item_revision > 0),
    body_md text NOT NULL,
    saved_at timestamptz NOT NULL,
    PRIMARY KEY (attempt_id, item_id, revision)
);

CREATE TABLE exam_reports (
    id text PRIMARY KEY,
    attempt_id text NOT NULL REFERENCES exam_attempts(id),
    item_id text NOT NULL,
    item_revision integer NOT NULL CHECK (item_revision > 0),
    concern_md text NOT NULL,
    reported_at timestamptz NOT NULL
);
