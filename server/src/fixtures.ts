import { readFile } from "node:fs/promises";
import type { Focus, ResumeRequest, Source, StudyNode, StudyRecord, StudyRoute } from "./model.ts";

interface Sample {
  sources: Source[];
  textbook_flow: {
    graph: { id: string };
    nodes: StudyNode[];
    routes: StudyRoute[];
    initial_focus: Focus;
    records: StudyRecord[];
    api: { method: string; path: string; expected_status: number; body?: object; headers?: Record<string, string> }[];
  };
  workflows: {
    resume_branch: ResumeFixture & { alternate: ResumeFixture };
  };
}

interface ResumeFixture {
  request: ResumeRequest;
  expected: { result: { reply_md: string; next_step_md: string } };
}

export const fixture = JSON.parse(await readFile(new URL(
  "../../study-agent-backend/docs/development/examples.json", import.meta.url,
), "utf8")) as Sample;

export const miniTextbook = await readFile(new URL(
  "../../study-agent-backend/docs/development/fixtures/network-mini-textbook.md", import.meta.url,
), "utf8");
