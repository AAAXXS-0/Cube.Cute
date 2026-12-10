ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_allowed_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_allowed_check CHECK (kind IN (
    'teacher_message', 'resume_branch', 'textbook_plan', 'goal_prepare', 'manual_merge',
    'keeper_related', 'workspace_scan', 'plan_intake', 'normalize_records', 'milestone_next',
    'generate_exam', 'exam_check', 'exam_review', 'keeper_memory', 'goal_limited',
    'distill_board', 'keeper_delegation'
));

CREATE TABLE node_boards (
    learner_id text NOT NULL REFERENCES learners(id),
    graph_id text NOT NULL,
    node_id text NOT NULL,
    cards_revision integer NOT NULL DEFAULT 1 CHECK (cards_revision > 0),
    strokes_revision integer NOT NULL DEFAULT 1 CHECK (strokes_revision > 0),
    cards jsonb NOT NULL DEFAULT '[]'::jsonb,
    connectors jsonb NOT NULL DEFAULT '[]'::jsonb,
    strokes jsonb NOT NULL DEFAULT '[]'::jsonb,
    floating_scratchpad jsonb,
    last_distilled_at timestamptz,
    last_distilled_revisions jsonb,
    last_teacher_strokes_revision integer,
    last_teacher_image_signature text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, node_id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE board_snapshots (
    learner_id text NOT NULL REFERENCES learners(id),
    graph_id text NOT NULL,
    node_id text NOT NULL,
    id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    cards_revision integer NOT NULL CHECK (cards_revision > 0),
    strokes_revision integer NOT NULL CHECK (strokes_revision > 0),
    document jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id, revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE keeper_activities (
    learner_id text NOT NULL REFERENCES learners(id),
    graph_id text NOT NULL,
    node_id text,
    id text NOT NULL,
    job_id text REFERENCES jobs(id) ON DELETE SET NULL,
    operation text NOT NULL,
    status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    summary_md text NOT NULL,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX keeper_activities_by_graph
    ON keeper_activities (learner_id, graph_id, created_at DESC, id DESC);
