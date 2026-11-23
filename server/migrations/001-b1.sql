CREATE TABLE learners (
    id text PRIMARY KEY
);

CREATE TABLE graphs (
    learner_id text NOT NULL REFERENCES learners(id),
    id text NOT NULL,
    document jsonb NOT NULL,
    PRIMARY KEY (learner_id, id)
);

CREATE TABLE object_revisions (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('node', 'record', 'route', 'source')),
    id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    node_id text,
    document jsonb NOT NULL,
    PRIMARY KEY (learner_id, kind, id, revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id),
    CHECK ((kind = 'record') = (node_id IS NOT NULL))
);

CREATE INDEX object_revisions_by_graph ON object_revisions (learner_id, graph_id, kind, id, revision DESC);
CREATE INDEX object_revisions_by_node ON object_revisions (learner_id, node_id, id, revision DESC)
    WHERE kind = 'record';

CREATE TABLE learner_focus (
    learner_id text PRIMARY KEY REFERENCES learners(id),
    focus jsonb
);

CREATE TABLE node_checkpoints (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    checkpoint jsonb NOT NULL,
    PRIMARY KEY (learner_id, node_id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE node_completions (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    marked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, node_id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE jobs (
    id text PRIMARY KEY,
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('teacher_message', 'resume_branch')),
    input jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'succeeded', 'needs_source', 'failed')),
    stage text NOT NULL DEFAULT 'queued',
    result jsonb,
    error jsonb,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token uuid,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id),
    CHECK ((status = 'running') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);

CREATE INDEX jobs_by_learner ON jobs (learner_id, graph_id, created_at DESC);
CREATE INDEX jobs_claimable ON jobs (created_at) WHERE status IN ('queued', 'running');

CREATE TABLE branch_returns (
    id text PRIMARY KEY,
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    branch_id text NOT NULL,
    restored_focus jsonb NOT NULL,
    job_id text NOT NULL UNIQUE REFERENCES jobs(id),
    returned_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE INDEX branch_returns_by_node ON branch_returns (learner_id, branch_id, returned_at DESC);

CREATE TABLE idempotent_requests (
    learner_id text NOT NULL REFERENCES learners(id),
    operation text NOT NULL,
    request_key text NOT NULL,
    fingerprint text NOT NULL,
    response jsonb NOT NULL,
    PRIMARY KEY (learner_id, operation, request_key)
);
