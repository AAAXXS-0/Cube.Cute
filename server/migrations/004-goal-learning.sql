ALTER TABLE jobs DROP CONSTRAINT jobs_check1;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_scope_check CHECK (
    (kind IN ('teacher_message', 'resume_branch') AND node_id IS NOT NULL)
    OR (kind IN ('textbook_plan', 'goal_prepare', 'manual_merge') AND node_id IS NULL)
);

CREATE TABLE goal_candidates (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    position integer NOT NULL CHECK (position >= 0),
    document jsonb NOT NULL,
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX goal_candidates_by_graph ON goal_candidates (learner_id, graph_id, position, id);

CREATE TABLE goal_milestones (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    document jsonb NOT NULL,
    PRIMARY KEY (learner_id, id, revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX goal_milestones_by_graph ON goal_milestones (learner_id, graph_id, id, revision DESC);

CREATE TABLE goal_plans (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    job_id text NOT NULL UNIQUE REFERENCES jobs(id),
    PRIMARY KEY (learner_id, graph_id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
