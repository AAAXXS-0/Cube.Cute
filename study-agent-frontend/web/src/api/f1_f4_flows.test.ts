import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockStudyApi } from './mockStudyApi';

describe('MockStudyApi F1-F4 demo flows', () => {
  let api: MockStudyApi;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T02:00:00Z'));
    localStorage.clear();
    api = new MockStudyApi({ latency: 0 });
    api.reset();
  });

  afterEach(() => vi.useRealTimers());

  it('manages node blackboard cards, strokes revision, and Keeper distill_board', async () => {
    const board = await api.getBoard('node_b');
    expect(board.cards.length).toBeGreaterThanOrEqual(2);
    const updated = await api.saveBoard('node_b', {
      strokes: [{ id: 's1', color: '#000', width: 2, points: [{ x: 10, y: 10 }, { x: 40, y: 40 }] }],
    });
    expect(updated.board.strokes_revision).toBe(board.strokes_revision + 1);

    const { job_id } = await api.distillBoard('node_b', true);
    expect(job_id).toBeTruthy();
    vi.setSystemTime(Date.now() + 700);
    const job = await api.getJob(job_id!);
    expect(job.status).toBe('succeeded');

    const activities = await api.getKeeperActivity('g_network');
    expect(activities.some((a) => a.kind === 'distill_board')).toBe(true);
  });

  it('computes deterministic mastery with unresolved high-severity gap cap and exports Obsidian zip', async () => {
    const ws = await api.getWorkspace('g_network');
    await api.saveRecord('node_a', {
      kind: 'explanation',
      body_md: '权威数据更新后，TTL 从权威更新时刻开始算。',
      refs: [],
      action: 'finish_expression',
      expected_focus_revision: ws.focus.revision,
    });
    const masteryAfterError = await api.getMastery('g_network');
    const nodeAMastery = masteryAfterError.nodes.find((n) => n.node_id === 'node_a');
    expect(nodeAMastery?.objectives[0].has_unresolved_gap).toBe(true);

    const zipBlob = await api.exportObsidianZip('g_network');
    expect(zipBlob.type).toBe('application/zip');
    expect(zipBlob.size).toBeGreaterThan(100);
  });

  it('supports goal milestone loop, candidate adoption, and <7d study checklist', async () => {
    const graphs = await api.listGraphs();
    const goalGraph = graphs.find((g) => g.mode === 'goal')!;
    const ws = await api.getWorkspace(goalGraph.id);
    expect(ws.milestones.length).toBeGreaterThanOrEqual(1);
    const activeMs = ws.milestones.find((m) => m.status === 'active')!;
    const cand = ws.candidates.find((c) => c.status === 'proposed')!;

    const adopted = await api.decideSuggestion(cand.id, 'adopt');
    expect(adopted.status).toBe('adopted');
    expect(adopted.adopted_node_id).toBeTruthy();

    await api.updateMilestone(activeMs.id, { base_revision: activeMs.revision, status: 'achieved' });
    const afterLoop = await api.getWorkspace(goalGraph.id);
    expect(afterLoop.milestones.filter((m) => m.status === 'active')).toHaveLength(1);
    expect(afterLoop.milestones.filter((m) => m.status === 'achieved')).toHaveLength(1);

    const { job_id } = await api.submitPlan(goalGraph.id, { intent: 'limited', source_refs: [], days_available: 3 });
    vi.setSystemTime(Date.now() + 900);
    await api.getJob(job_id);
    const withChecklist = await api.getWorkspace(goalGraph.id);
    expect(withChecklist.study_checklist?.items.length).toBeGreaterThan(0);
  });

  it('runs timed exam preview -> start (focus lock) -> save -> erratum -> submit -> review', async () => {
    const ws = await api.getWorkspace('g_network');
    const preview = await api.getExamPreview('node_e');
    const { attempt, focus } = await api.startExam('node_e', preview.preview_revision, ws.focus.revision);
    expect(focus.lock?.kind).toBe('exam');

    await expect(api.startFocus('node_b', focus.revision)).rejects.toMatchObject({ code: 'EXAM_LOCKED' });

    const itemId = attempt.items[0].id;
    await api.saveExamAnswer(attempt.id, itemId, '因为 12:01:30 仍在 120s 有效期内。', 0);
    await api.reportExamItem(attempt.id, itemId, '未说明是否启用 Serve-Stale');

    const rulesReply = await api.askExamRules(attempt.id, '这道题答案是什么？');
    expect(rulesReply.reply_md).toContain('不能提供解题提示');

    const submitted = await api.submitExam(attempt.id);
    expect(submitted.attempt.status).toBe('submitted');
    expect(submitted.focus.lock).toBeNull();
    expect(submitted.attempt.items[0].erratum).toBeTruthy();
    expect(submitted.attempt.answers[itemId].body_md).toContain('120s');
  });
});
