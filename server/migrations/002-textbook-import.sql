ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ALTER COLUMN node_id DROP NOT NULL;
ALTER TABLE jobs ADD CHECK (
    (kind IN ('teacher_message', 'resume_branch') AND node_id IS NOT NULL)
    OR (kind = 'textbook_plan' AND node_id IS NULL)
);

CREATE TABLE source_files (
    learner_id text NOT NULL,
    graph_id text NOT NULL,
    id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    filename text NOT NULL,
    media_type text NOT NULL CHECK (media_type IN ('text/markdown', 'text/plain', 'application/pdf')),
    purpose text NOT NULL CHECK (purpose IN ('textbook', 'assessment', 'supplement')),
    original bytea NOT NULL,
    sections jsonb,
    PRIMARY KEY (learner_id, id, revision),
    FOREIGN KEY (learner_id, graph_id) REFERENCES graphs(learner_id, id)
);

CREATE TABLE textbook_plans (
    job_id text PRIMARY KEY REFERENCES jobs(id),
    request jsonb NOT NULL,
    response jsonb NOT NULL
);
