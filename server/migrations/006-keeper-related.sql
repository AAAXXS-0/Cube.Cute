ALTER TABLE jobs DROP CONSTRAINT jobs_kind_scope_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_scope_check CHECK (
    (kind IN ('teacher_message', 'resume_branch', 'keeper_related') AND node_id IS NOT NULL)
    OR (kind IN ('textbook_plan', 'goal_prepare', 'manual_merge') AND node_id IS NULL)
);

CREATE TABLE keeper_suggestions (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text NOT NULL,
    id text NOT NULL,
    teacher_job_id text NOT NULL REFERENCES jobs(id),
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX keeper_suggestions_by_node ON keeper_suggestions (learner_id, node_id, updated_at, id);
