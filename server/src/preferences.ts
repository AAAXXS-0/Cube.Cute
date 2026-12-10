import type { PoolClient } from "pg";
import { ApiError } from "./model.ts";
import type { LearnerPreferences } from "./model.ts";

export const defaultPreferences: LearnerPreferences = {
  proactive_level: "balanced",
  board_hint_mode: "sticky",
  auto_distill_board: true,
  board_idle_distill_seconds: 300,
  visual_preference: "none",
};

export async function readPreferences(client: PoolClient, learner: string): Promise<LearnerPreferences> {
  const { rows } = await client.query<{ document: Partial<LearnerPreferences> }>(
    "SELECT document FROM learner_preferences WHERE learner_id = $1",
    [learner],
  );
  return { ...defaultPreferences, ...(rows[0]?.document ?? {}) };
}

export async function updatePreferences(
  client: PoolClient,
  learner: string,
  patch: Partial<LearnerPreferences>,
): Promise<LearnerPreferences> {
  const current = await readPreferences(client, learner);
  const next: LearnerPreferences = {
    proactive_level: patch.proactive_level ?? current.proactive_level,
    board_hint_mode: patch.board_hint_mode ?? current.board_hint_mode,
    auto_distill_board: patch.auto_distill_board ?? current.auto_distill_board,
    board_idle_distill_seconds: patch.board_idle_distill_seconds ?? current.board_idle_distill_seconds,
    visual_preference: patch.visual_preference ?? current.visual_preference,
    ...(patch.visual_style !== undefined || current.visual_style !== undefined
      ? { visual_style: patch.visual_style ?? current.visual_style }
      : {}),
  };
  if (next.visual_style !== undefined && next.visual_style.length > 200) {
    throw new ApiError(422, "INVALID_INPUT", "图示风格最多 200 字符");
  }
  if (!Number.isInteger(next.board_idle_distill_seconds) ||
    next.board_idle_distill_seconds < 30 || next.board_idle_distill_seconds > 3600) {
    throw new ApiError(422, "INVALID_INPUT", "黑板自动整理停笔秒数须在 30 到 3600 之间");
  }
  await client.query(
    `INSERT INTO learner_preferences (learner_id, document, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (learner_id) DO UPDATE SET document = excluded.document, updated_at = now()`,
    [learner, next],
  );
  return next;
}

export interface ScanGateInput {
  proactive_level: LearnerPreferences["proactive_level"];
  body_md: string;
  previous_body_md: string;
  last_saved_at: Date | null;
  last_scan_at: Date | null;
  now: Date;
}

export interface ScanGateDecision {
  passed: boolean;
  chars_delta: number;
  idle_seconds: number;
  cooldown_remaining_seconds: number;
  reason: "quiet" | "idle" | "small_edit" | "cooldown" | "passed";
}

function changedCharacters(current: string, previous: string): number {
  const left = [...current.normalize("NFKC")];
  const right = [...previous.normalize("NFKC")];
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  return Math.max(left.length - prefix - suffix, right.length - prefix - suffix);
}

function hasCompleteBlock(current: string, previous: string): boolean {
  const blocks = current.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  return blocks.some((block) => block.length >= 20 && !previous.includes(block));
}

export function evaluateScanGate(input: ScanGateInput): ScanGateDecision {
  const charsDelta = changedCharacters(input.body_md, input.previous_body_md);
  const idleSeconds = input.last_saved_at
    ? Math.max(0, Math.floor((input.now.getTime() - input.last_saved_at.getTime()) / 1_000))
    : Number.MAX_SAFE_INTEGER;
  const cooldown = input.proactive_level === "active" ? 90 : 180;
  const elapsed = input.last_scan_at ? (input.now.getTime() - input.last_scan_at.getTime()) / 1_000 : Infinity;
  const remaining = Math.max(0, Math.ceil(cooldown - elapsed));
  if (input.proactive_level === "quiet") {
    return { passed: false, chars_delta: charsDelta, idle_seconds: idleSeconds,
      cooldown_remaining_seconds: remaining, reason: "quiet" };
  }
  if (idleSeconds < 60) {
    return { passed: false, chars_delta: charsDelta, idle_seconds: idleSeconds,
      cooldown_remaining_seconds: remaining, reason: "idle" };
  }
  if (charsDelta < 60 && !hasCompleteBlock(input.body_md, input.previous_body_md)) {
    return { passed: false, chars_delta: charsDelta, idle_seconds: idleSeconds,
      cooldown_remaining_seconds: remaining, reason: "small_edit" };
  }
  if (remaining > 0) {
    return { passed: false, chars_delta: charsDelta, idle_seconds: idleSeconds,
      cooldown_remaining_seconds: remaining, reason: "cooldown" };
  }
  return { passed: true, chars_delta: charsDelta, idle_seconds: idleSeconds,
    cooldown_remaining_seconds: 0, reason: "passed" };
}
