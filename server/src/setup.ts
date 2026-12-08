import { readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { pathToFileURL } from "node:url";
import { database, getFocus, putVersion, transaction } from "./db.ts";
import { fixture, miniTextbook } from "./fixtures.ts";

export async function migrate(pool: Pool): Promise<void> {
  const versions = [
    "001-b1", "002-textbook-import", "003-route-proposals", "004-goal-learning",
    "005-learning-feedback", "006-keeper-related", "007-timed-exams", "008-contract-1.0",
  ];
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(1721001)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)");
    const { rows } = await client.query<{ version: string }>("SELECT version FROM schema_migrations");
    const applied = new Set(rows.map(({ version }) => version));
    for (const version of versions) {
      if (applied.has(version)) continue;
      const sql = await readFile(new URL(`../migrations/${version}.sql`, import.meta.url), "utf8");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations VALUES ($1)", [version]);
    }
  });
}

export async function seed(pool: Pool, learner: string): Promise<void> {
  const { graph, nodes, routes, initial_focus: focus } = fixture.textbook_flow;
  await transaction(pool, async (client) => {
    await client.query("INSERT INTO learners VALUES ($1) ON CONFLICT DO NOTHING", [learner]);
    const existingFocus = await getFocus(client, learner, true);
    await client.query("INSERT INTO graphs VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [learner, graph.id, graph]);
    for (const source of fixture.sources) {
      const document = source.id === "src_mini_book" ? { ...source, content_md: miniTextbook } : source;
      await putVersion(client, learner, graph.id, "source", document, null, true);
    }
    // The question, branch, branch record and resumed answer are created by the B1 API.
    for (const node of nodes.filter((entry) => entry.kind !== "branch")) {
      await putVersion(client, learner, graph.id, "node", node, null, true);
    }
    for (const route of routes) {
      await putVersion(client, learner, graph.id, "route", route, null, true);
    }
    const examTable = await client.query<{ exists: boolean }>("SELECT to_regclass('exam_definitions') IS NOT NULL AS exists");
    if (examTable.rows[0].exists) {
      const { preview_revision, ...preview } = fixture.exam_flow.preview.response.data;
      const { attempt, items } = fixture.exam_flow.start.response.data;
      const sampleSolutions: Record<string, string> = {
        item_dns_ttl: "可能。缓存从 12:00:00 起有效 120 秒，到 12:02:00 才到期。12:01:30 还有 30 秒，递归解析器仍可能用旧缓存作答。",
      };
      await client.query(
        `INSERT INTO exam_definitions (learner_id, graph_id, node_id, preview_revision, question_set_revision, preview, items)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [learner, graph.id, attempt.node_id, preview_revision, attempt.question_set_revision, preview,
          JSON.stringify(items.map((item) => ({ ...item, solution_md: sampleSolutions[item.id] })))],
      );
    }
    const goal = fixture.goal_flow;
    const goalGraph = await client.query(
      "INSERT INTO graphs VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [learner, goal.graph.id, goal.graph],
    );
    if (goalGraph.rowCount) {
      for (const node of goal.adopted_nodes) await putVersion(client, learner, goal.graph.id, "node", node);
      for (const record of goal.sample_records) {
        await putVersion(client, learner, goal.graph.id, "record", record, record.node_id);
      }
      await client.query(
        "INSERT INTO node_completions (learner_id, graph_id, node_id, marked_at) VALUES ($1, $2, $3, $4)",
        [learner, goal.graph.id, goal.completion_after_learning.node_id, goal.completion_after_learning.marked_at],
      );
    }
    const keeper = fixture.keeper_case;
    const keeperGraph = await client.query(
      "INSERT INTO graphs VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [learner, keeper.prior_graph.id, keeper.prior_graph],
    );
    if (keeperGraph.rowCount) {
      await putVersion(client, learner, keeper.prior_graph.id, "node", keeper.prior_node);
      await putVersion(client, learner, keeper.prior_graph.id, "record", keeper.prior_record, keeper.prior_record.node_id);
    }
    if (existingFocus === null) {
      await client.query("UPDATE learner_focus SET focus = $2 WHERE learner_id = $1", [learner, focus]);
      await client.query(
        `INSERT INTO node_checkpoints (learner_id, graph_id, node_id, checkpoint)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [learner, graph.id, focus.node_id, focus.checkpoint],
      );
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2];
  const pool = database();
  try {
    if (action === "migrate") {
      await migrate(pool);
      console.log("Migrations applied");
    } else if (action === "seed") {
      await seed(pool, process.env.DEV_LEARNER_ID ?? "demo");
      console.log("B1 demo seeded");
    } else {
      throw new Error("Expected migrate or seed");
    }
  } finally {
    await pool.end();
  }
}
