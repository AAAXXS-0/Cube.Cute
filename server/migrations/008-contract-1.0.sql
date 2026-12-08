ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_scope_check;
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_check;
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_check1;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS run_after timestamptz NOT NULL DEFAULT now();
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS superseded_by text;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_allowed_check CHECK (kind IN (
    'teacher_message', 'resume_branch', 'textbook_plan', 'goal_prepare', 'manual_merge',
    'keeper_related', 'workspace_scan', 'plan_intake', 'normalize_records', 'milestone_next',
    'generate_exam', 'exam_check', 'exam_review', 'keeper_memory', 'goal_limited'
));

ALTER TABLE object_revisions DROP CONSTRAINT IF EXISTS object_revisions_check;
ALTER TABLE object_revisions ADD CONSTRAINT object_revisions_record_scope_check CHECK (
    kind <> 'record'
    OR node_id IS NOT NULL
    OR document->>'kind' = 'imported'
);

ALTER TABLE source_files DROP CONSTRAINT IF EXISTS source_files_media_type_check;
ALTER TABLE source_files DROP CONSTRAINT IF EXISTS source_files_purpose_check;
ALTER TABLE source_files ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'file';
ALTER TABLE source_files ADD COLUMN IF NOT EXISTS sha256 text;
ALTER TABLE source_files ADD COLUMN IF NOT EXISTS source_url text;
ALTER TABLE source_files ADD COLUMN IF NOT EXISTS accessed_at timestamptz;
ALTER TABLE source_files ADD CONSTRAINT source_files_media_type_check CHECK (media_type IN (
    'text/markdown', 'text/plain', 'application/pdf', 'text/html',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/epub+zip'
));
ALTER TABLE source_files ADD CONSTRAINT source_files_purpose_check CHECK (
    purpose IN ('textbook', 'assessment', 'supplement', 'records')
);
CREATE UNIQUE INDEX IF NOT EXISTS source_files_fingerprint
    ON source_files (learner_id, graph_id, sha256)
    WHERE sha256 IS NOT NULL;

CREATE TABLE learner_preferences (
    learner_id text PRIMARY KEY REFERENCES learners(id),
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge_points (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    title text NOT NULL,
    aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
    source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX knowledge_points_by_graph ON knowledge_points (learner_id, graph_id, id);

CREATE TABLE graph_relations (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    relation_kind text NOT NULL CHECK (
        relation_kind IN ('prerequisite', 'shared_concept', 'analogy', 'related')
    ),
    from_node_ref jsonb,
    from_knowledge_point_id text,
    to_node_ref jsonb,
    to_knowledge_point_id text,
    reason_md text NOT NULL,
    source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'suggested'
        CHECK (status IN ('suggested', 'retracted', 'dismissed')),
    task_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX graph_relations_by_graph ON graph_relations (learner_id, graph_id, updated_at DESC);

CREATE TABLE normalization_issues (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    source_ref jsonb,
    record_ref jsonb,
    code text NOT NULL,
    severity text NOT NULL CHECK (severity IN ('blocking', 'note')),
    message text NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX normalization_issues_by_graph
    ON normalization_issues (learner_id, graph_id, created_at DESC);

CREATE TABLE memory_entries (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    node_id text,
    id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('misconception', 'conflict', 'impact')),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'closed')),
    document jsonb NOT NULL,
    task_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);
CREATE INDEX memory_entries_by_graph
    ON memory_entries (learner_id, graph_id, kind, status, updated_at DESC);

CREATE TABLE job_events (
    job_id text NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    event text NOT NULL CHECK (event IN ('started', 'model_call', 'section', 'result', 'error')),
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (job_id, sequence)
);

CREATE TABLE job_sections (
    job_id text NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    section_id text NOT NULL,
    document jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (job_id, section_id)
);

CREATE TABLE execution_receipts (
    job_id text PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    receipt jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE expression_scan_state (
    learner_id text NOT NULL REFERENCES learners(id),
    node_id text NOT NULL,
    last_saved_at timestamptz,
    last_scan_at timestamptz,
    last_scanned_record_id text,
    last_scanned_revision integer,
    baseline_body text NOT NULL DEFAULT '',
    PRIMARY KEY (learner_id, node_id)
);

CREATE TABLE public_source_candidates (
    learner_id text NOT NULL REFERENCES learners(id),
    id text NOT NULL,
    query text NOT NULL,
    title text NOT NULL,
    url text NOT NULL,
    excerpt_md text NOT NULL,
    accessed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (learner_id, id)
);

CREATE TABLE exam_item_states (
    attempt_id text NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    item_id text NOT NULL,
    item_revision integer NOT NULL CHECK (item_revision > 0),
    disposition text NOT NULL CHECK (disposition IN ('keep', 'erratum', 'void')),
    reason_md text NOT NULL,
    prompt_md text,
    published_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (attempt_id, item_id, item_revision)
);

CREATE TABLE exam_check_queue (
    id text PRIMARY KEY,
    attempt_id text NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    item_id text NOT NULL,
    item_revision integer NOT NULL CHECK (item_revision > 0),
    report_id text,
    priority integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    job_id text UNIQUE REFERENCES jobs(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (attempt_id, item_id, item_revision)
);
CREATE INDEX exam_check_queue_claim
    ON exam_check_queue (status, priority DESC, created_at, id);

CREATE TABLE exam_reviews (
    id text PRIMARY KEY,
    attempt_id text NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    record_id text NOT NULL,
    record_revision integer NOT NULL CHECK (record_revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (attempt_id, record_id, record_revision)
);

ALTER TABLE branch_returns ADD COLUMN IF NOT EXISTS to_mainline boolean NOT NULL DEFAULT false;

ALTER TABLE keeper_suggestions ADD COLUMN IF NOT EXISTS focus_at_creation jsonb;
ALTER TABLE keeper_suggestions ADD COLUMN IF NOT EXISTS task_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
