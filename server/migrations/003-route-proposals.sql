CREATE TABLE route_proposals (
    id text PRIMARY KEY REFERENCES textbook_plans(job_id),
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    decision text CHECK (decision IN ('adopt', 'dismiss')),
    decision_result jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id),
    CHECK ((decision IS NULL AND decision_result IS NULL AND decided_at IS NULL)
        OR (decision IS NOT NULL AND decision_result IS NOT NULL AND decided_at IS NOT NULL))
);
