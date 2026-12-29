import { decode } from './contracts.mjs';

export const reviewUndoMs=5000;

// The same selection drives the release digest and the runnable list. Bind to
// the review destination, not a user-editable slug, tag or request ownerId.
// An approval after publication cannot retroactively authorize a snapshot.
export function frozenRegressions(db,agentId,{revisionOnly=false,allowLocalUnscoped=false,ownerId=null}={}) {
  const rows=db.prepare(`WITH eligible AS (
    SELECT i.id AS item_id,v.id AS version_id,v.dataset_id,v.created_by
    FROM dataset_versions v
    JOIN datasets ds ON ds.id=v.dataset_id AND ds.kind='regression'
    JOIN dataset_items i ON i.version_id=v.id AND i.dataset_id=ds.id
    JOIN review_decisions d ON d.id=i.item_key AND d.id=json_extract(i.expected_json,'$.decisionId')
    JOIN review_queue q ON q.id=d.queue_id AND q.trace_id=i.source_trace_id
    JOIN review_decisions s ON s.queue_id=d.queue_id AND s.reviewer_id<>d.reviewer_id
    JOIN traces t ON t.trace_id=q.trace_id
    WHERE v.frozen=1 AND (? IS NULL OR v.created_by=?)
      AND i.split='regression' AND i.status='reviewed' AND i.tdd_status='verified_red_green'
      AND json_extract(i.expected_json,'$.humanPass')=0
      AND q.kind='single' AND q.status='confirmed'
      AND d.role='primary' AND d.status='confirmed' AND d.verdict='fail'
      AND s.role='independent' AND s.status='confirmed' AND s.verdict=d.verdict
      AND max(d.updated_ms,s.updated_ms)+?<=v.created_ms
      AND json_extract(d.data_json,'$.regressionId') IS NOT NULL
      AND ds.id=coalesce(json_extract(d.data_json,'$.regressionDatasetId'),
        (SELECT dataset_id FROM dataset_items WHERE id=json_extract(d.data_json,'$.regressionId')),
        CASE WHEN ds.slug='review-regression' THEN ds.id END)
      AND (CASE WHEN json_type(d.data_json,'$.agentId') IS NULL THEN t.agent_id
        ELSE json_extract(d.data_json,'$.agentId') END=?
        OR (?=1 AND t.source='http' AND t.owner_id=v.created_by
          AND t.agent_id IS NULL AND json_extract(d.data_json,'$.agentId') IS NULL
          AND EXISTS(SELECT 1 FROM users u WHERE u.id=t.owner_id AND u.role='admin')))
      AND (t.owner_id=v.created_by OR t.owner_id='key:environment'
        OR EXISTS(SELECT 1 FROM api_keys k WHERE t.owner_id='key:'||k.id AND k.created_by=v.created_by)
        OR (t.source='runtime' AND EXISTS(SELECT 1 FROM turns r WHERE r.owner_id=t.owner_id AND r.trace_id=t.trace_id)))
  ), selected AS (
    -- An authorized set remains versioned even if its newest snapshot
    -- retires every required row. Do not revive a pre-publication receipt.
    SELECT v.dataset_id,v.created_by,max(v.version) AS version
    FROM dataset_versions v
    JOIN (SELECT DISTINCT dataset_id,created_by FROM eligible) USING(dataset_id,created_by)
    WHERE v.frozen=1 GROUP BY v.dataset_id,v.created_by
  )
  SELECT i.item_key AS id,i.id AS item_id,v.id AS version_id,v.dataset_id,v.version,v.content_sha256
      ${revisionOnly?',v.created_by AS snapshot_owner':''}
    ${revisionOnly?'':',i.input_json,i.assertions_json AS assertion_spec_json'}
  FROM selected JOIN dataset_versions v USING(dataset_id,created_by,version)
  LEFT JOIN eligible e ON e.version_id=v.id
  LEFT JOIN dataset_items i ON i.id=e.item_id
  WHERE ?=1 OR i.id IS NOT NULL
  ORDER BY v.dataset_id,v.version,i.item_key`).all(ownerId,ownerId,reviewUndoMs,agentId,Number(allowLocalUnscoped),Number(revisionOnly));
  return rows.map(decode);
}
