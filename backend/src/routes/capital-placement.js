import { all, get, run } from '../db.js';

export async function lockPlacementSequence() {
  await run('UPDATE capital_readiness_placement_sequence SET last_position = last_position WHERE id = 1');
}

export async function reservePlacementOrder() {
  const row = await get('UPDATE capital_readiness_placement_sequence SET last_position = last_position + 1 WHERE id = 1 RETURNING last_position');
  return row.last_position;
}

async function firstOpenBranch(model, sponsor, width) {
  const branches = width === 2 ? '(1), (2)' : '(1), (2), (3)';
  return get(
    `WITH RECURSIVE tree(id, ordinal, depth, path) AS (
       SELECT id, ordinal, 0, CAST('' AS TEXT) FROM capital_readiness_placements WHERE model = ? AND id = ?
       UNION ALL
       SELECT p.id, p.ordinal, tree.depth + 1, tree.path || CAST(p.branch AS TEXT)
       FROM capital_readiness_placements p JOIN tree ON tree.id = p.parent_id WHERE p.model = ?
     ), branches(branch) AS (VALUES ${branches})
     SELECT tree.id, tree.ordinal, branches.branch
     FROM tree CROSS JOIN branches
     LEFT JOIN capital_readiness_placements p
       ON p.model = ? AND p.parent_id = tree.id AND p.branch = branches.branch
     WHERE p.id IS NULL
     ORDER BY tree.depth, tree.path, branches.branch LIMIT 1`,
    [model, sponsor, model, model],
  );
}

export async function assignPlacements(id, sponsor, ordinal) {
  const unilevel = sponsor == null ? null : await get(
    `SELECT id, ordinal FROM capital_readiness_placements WHERE model = 'unilevel' AND id = ?`, [sponsor],
  );
  if (sponsor != null && !unilevel) throw new Error('Invitation sponsor has no pilot placement');
  const binary = unilevel && await firstOpenBranch('binary', sponsor, 2);
  const matrix = unilevel && await firstOpenBranch('matrix', sponsor, 3);
  if (unilevel && (!binary || !matrix)) throw new Error('Incomplete sponsor placement');
  const directBranch = unilevel && await get(
    `SELECT COALESCE(MAX(branch), 0) + 1 AS branch FROM capital_readiness_placements
     WHERE model = 'unilevel' AND parent_id = ?`, [sponsor],
  );
  for (const [model, parent, branch] of [
    ['unilevel', unilevel, directBranch?.branch], ['binary', binary, binary?.branch],
    ['matrix', matrix, matrix?.branch], ['global', null, null],
  ]) {
    await run(
      `INSERT INTO capital_readiness_placements (model, id, ordinal, parent_id, parent_ordinal, branch)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [model, id, ordinal, parent?.id ?? null, parent?.ordinal ?? null, parent ? branch : null],
    );
  }
}

export async function placementViews(memberId) {
  // Global ordinals are shown only for the member and their own referral descendants.
  const rows = await all(
    `WITH RECURSIVE tree(model, id, depth) AS (
       SELECT model, id, 0 FROM capital_readiness_placements WHERE id = ? AND model <> 'global'
       UNION ALL
       SELECT p.model, p.id, t.depth + 1 FROM capital_readiness_placements p
       JOIN tree t ON p.model = t.model AND p.parent_id = t.id
     ), visible(model, id, depth) AS (
       SELECT model, id, depth FROM tree
       UNION ALL SELECT 'global', id, 0 FROM tree WHERE model = 'unilevel'
     )
     SELECT p.model, m.member_code, parent.member_code AS parent_code, p.ordinal, p.branch, t.depth, i.status
     FROM visible t JOIN capital_readiness_placements p ON p.model = t.model AND p.id = t.id
     JOIN members m ON m.id = p.id JOIN capital_readiness_interest i ON i.id = p.id
     LEFT JOIN members parent ON parent.id = p.parent_id AND t.depth > 0
     ORDER BY t.depth, p.ordinal`, [memberId],
  );
  const views = { unilevel: [], binary: [], matrix: [], global: [] };
  for (const { model, ordinal, branch, depth, ...record } of rows) {
    views[model].push({ ...record, ordinal: Number(ordinal), branch: Number(depth) && branch != null ? Number(branch) : null, depth: Number(depth) });
  }
  return views;
}
