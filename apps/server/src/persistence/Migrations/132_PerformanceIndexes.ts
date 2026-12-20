import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Pure index maintenance & partial-index speedups adopted from upstream T3 Code
 * migrations 136, 137, 140, 141, 142, 146, 160, 164, 165, 169, and 171.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Drop unused indexes (upstream 136) to cut SQLite write amplification.
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_nodes_parent_idx`;
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_nodes_provider_turn_idx`;
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_turn_items_provider_turn_idx`;

  // Effect outbox claim & prune indexes (upstream 137, 146).
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_effect_outbox_claim_idx`;
  yield* sql`
    CREATE INDEX orchestration_v2_effect_outbox_claim_idx
    ON orchestration_v2_effect_outbox(status, available_at, created_at, effect_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_effect_outbox_prune_settled_idx
    ON orchestration_v2_effect_outbox(status, completed_at)
    WHERE status IN ('succeeded', 'cancelled')
  `;

  // Limit recovery & pending handoff partial indexes (upstream 140, 141).
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_limit_recovery_wake_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.limitRecovery.resetAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END
    )
    WHERE deleted_at IS NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.limitRecovery.autoResume') END = 1
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_pending_handoff_idx
    ON orchestration_v2_projection_threads(updated_at, thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.handoff.state') END)
        IN ('pending', 'departing')
  `;

  // Worktree lookup & deleted-worktree storage cleanup partial indexes (upstream 142, 171).
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_worktree_lookup_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END,
      project_id,
      thread_id,
      archived_at
    )
    WHERE deleted_at IS NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_deleted_worktree_idx
    ON orchestration_v2_projection_threads(project_id)
    WHERE deleted_at IS NOT NULL
      AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END IS NOT NULL
  `;

  // Settled thread listing & provider thread/turn lookup indexes (upstream 160, 164, 165).
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_project_settled_idx
    ON orchestration_v2_projection_threads(
      project_id,
      deleted_at,
      archived_at,
      thread_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.environmentId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.delegatedFrom.threadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_native_id_idx
    ON orchestration_v2_projection_provider_threads(
      driver,
      provider_instance_id,
      CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END,
      thread_id
    )
    WHERE (
      CASE
        WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
      END
    ) IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_usage_idx
    ON orchestration_v2_projection_provider_turns(
      provider_thread_id,
      (CASE
        WHEN lower(json_extract(payload_json, '$.tokenUsage.updatedAt')) = 'now' THEN NULL
        ELSE julianday(json_extract(payload_json, '$.tokenUsage.updatedAt'))
      END) DESC,
      ordinal
    )
    WHERE json_extract(payload_json, '$.tokenUsage') IS NOT NULL
  `;

  // Live window read indexes for opening long threads without full-history scans (upstream 169).
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_run_attempts_live_idx
    ON orchestration_v2_projection_run_attempts(thread_id, root_node_id)
    WHERE status IN ('pending','starting','running','waiting')
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_live_idx
    ON orchestration_v2_projection_provider_turns(thread_id, node_id)
    WHERE status IN ('starting','running','waiting')
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_node_idx
    ON orchestration_v2_projection_provider_turns(node_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_live_idx
    ON orchestration_v2_projection_checkpoints(thread_id)
    WHERE status IN ('pending','capturing')
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_baseline_idx
    ON orchestration_v2_projection_checkpoints(thread_id)
    WHERE run_id IS NULL AND ordinal_within_scope = 0 AND status = 'ready'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_latest_ready_idx
    ON orchestration_v2_projection_checkpoints(thread_id, app_run_ordinal)
    WHERE status = 'ready' AND app_run_ordinal IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_run_idx
    ON orchestration_v2_projection_checkpoints(run_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_node_idx
    ON orchestration_v2_projection_checkpoints(node_id)
  `;
});
