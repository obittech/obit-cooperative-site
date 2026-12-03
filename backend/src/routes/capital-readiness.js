import { randomBytes } from 'node:crypto';
import { all, atomic, get, run } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError, Router } from '../router.js';
import { assignPlacements, lockPlacementSequence, placementViews, reservePlacementOrder } from './capital-placement.js';
import { audit } from '../utils/audit.js';

export const capitalReadinessRouter = new Router();
const noticeVersion = '2026-12-02';
const memberPath = '/api/me/capital-readiness';
const programmes = new Set(['equipment', 'market-access', 'business-growth']);

function pilotEnabled() {
  return process.env.CAPITAL_READINESS_PILOT === 'true' && process.env.CAPITAL_READINESS_SYNTHETIC === 'true';
}

async function requireActiveMember(req, lock = false) {
  const member = await get(
    `SELECT m.id, u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.status = 'ACTIVE'`,
    [req.user.id],
  );
  if (!member) throw new HttpError(403, 'Active cooperative membership is required');
  if (pilotEnabled() && !member.email.endsWith('@example.invalid')) {
    throw new HttpError(403, 'A synthetic pilot account is required');
  }
  if (lock) {
    const result = await run(
      `UPDATE members SET status = status WHERE id = ? AND status = 'ACTIVE'`, [member.id],
    );
    if (!result.changes) throw new HttpError(403, 'Active cooperative membership is required');
  }
  return member.id;
}

function requirePilot() {
  if (!pilotEnabled()) throw new HttpError(409, 'The member interest register is closed');
}

function noStore(req, res) {
  res.setHeader('Cache-Control', 'no-store');
}

capitalReadinessRouter.get(memberPath, requireAuth('member'), noStore, async (req, res) => {
  const id = await requireActiveMember(req);
  const interest = await get('SELECT status FROM capital_readiness_interest WHERE id = ?', [id]);
  const invite = await get('SELECT code FROM capital_readiness_invites WHERE id = ?', [id]);
  const referred = await get(
    "SELECT COUNT(*) AS total FROM capital_readiness_interest WHERE referrer_id = ? AND status = 'REGISTERED'",
    [id],
  );
  res.json(200, {
    enabled: pilotEnabled(),
    notice_version: noticeVersion,
    interest_status: interest?.status ?? null,
    invite_code: pilotEnabled() && interest?.status === 'REGISTERED' ? invite?.code ?? null : null,
    referred_members: Number(referred.total),
  });
});

capitalReadinessRouter.post(memberPath + '/invite', requireAuth('member'), noStore, async (req, res) => {
  requirePilot();
  const invite = await atomic(async () => {
    const id = await requireActiveMember(req, true);
    const interest = await get('SELECT status FROM capital_readiness_interest WHERE id = ?', [id]);
    if (interest?.status !== 'REGISTERED') {
      throw new HttpError(409, 'Register your interest before inviting other members');
    }
    const existing = await get('SELECT code FROM capital_readiness_invites WHERE id = ?', [id]);
    if (existing) return { code: existing.code };
    const code = randomBytes(16).toString('hex');
    await run('INSERT INTO capital_readiness_invites (id, code) VALUES (?, ?)', [id, code]);
    await audit(req.user.id, 'CAPITAL_READINESS_INVITE_CREATED', 'members', id);
    return { code };
  });
  res.json(200, invite);
});

capitalReadinessRouter.post(memberPath + '/interest', requireAuth('member'), noStore, async (req, res) => {
  requirePilot();
  if (req.body?.notice_version !== noticeVersion) {
    throw new HttpError(400, 'Read and acknowledge the current interest notice');
  }
  const code = req.body?.invite_code;
  if (code != null && (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code))) {
    throw new HttpError(422, 'This invitation link is invalid');
  }
  await atomic(async () => {
    // Validate the account before locking the shared placement sequence.
    await requireActiveMember(req);
    await lockPlacementSequence();
    const id = await requireActiveMember(req, true);
    const existing = await get('SELECT status FROM capital_readiness_interest WHERE id = ?', [id]);
    if (existing?.status === 'REGISTERED') return;
    const now = Date.now();
    if (existing) {
      await run(
        "UPDATE capital_readiness_interest SET status = 'REGISTERED', notice_version = ?, updated_ms = ? WHERE id = ?",
        [noticeVersion, now, id],
      );
    } else {
      const invite = code ? await get(
        `SELECT i.id FROM capital_readiness_invites i
         JOIN members m ON m.id = i.id
         JOIN users u ON u.id = m.user_id
         JOIN capital_readiness_interest interest ON interest.id = m.id
         WHERE i.code = ? AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
           AND interest.status = 'REGISTERED' AND u.email LIKE '%@example.invalid'
           AND EXISTS (SELECT 1 FROM capital_readiness_placements p WHERE p.model = 'unilevel' AND p.id = m.id)`, [code],
      ) : null;
      if (code && (!invite || String(invite.id) === String(id))) {
        throw new HttpError(422, 'This invitation link is invalid for your account');
      }
      await run(
        `INSERT INTO capital_readiness_interest (id, referrer_id, status, notice_version, created_ms, updated_ms)
         VALUES (?, ?, 'REGISTERED', ?, ?, ?)`, [id, invite?.id ?? null, noticeVersion, now, now],
      );
      await assignPlacements(id, invite?.id ?? null, await reservePlacementOrder());
    }
    await audit(req.user.id, 'CAPITAL_READINESS_INTEREST_REGISTERED', 'members', id, { noticeVersion });
  });
  res.json(200, { status: 'REGISTERED' });
});

capitalReadinessRouter.patch(memberPath + '/interest/withdraw', requireAuth('member'), noStore, async (req, res) => {
  await atomic(async () => {
    await requireActiveMember(req);
    await lockPlacementSequence();
    const id = await requireActiveMember(req, true);
    const result = await run(
      "UPDATE capital_readiness_interest SET status = 'WITHDRAWN', updated_ms = ? WHERE id = ? AND status = 'REGISTERED'",
      [Date.now(), id],
    );
    if (result.changes) {
      await run('DELETE FROM capital_readiness_preferences WHERE member_id = ?', [id]);
      await audit(req.user.id, 'CAPITAL_READINESS_INTEREST_WITHDRAWN', 'members', id);
    }
  });
  res.json(200, { status: 'WITHDRAWN' });
});

capitalReadinessRouter.get(memberPath + '/network', requireAuth('member'), noStore, async (req, res) => {
  const memberId = await requireActiveMember(req);
  const levels = await all(
    `WITH RECURSIVE levels(id, depth) AS (
       SELECT id, 1 FROM capital_readiness_interest WHERE referrer_id = ?
       UNION ALL
       SELECT i.id, l.depth + 1
       FROM levels l JOIN capital_readiness_interest i ON i.referrer_id = l.id
       WHERE l.depth < 3
     )
     SELECT l.depth, COUNT(*) AS total
     FROM levels l JOIN capital_readiness_interest i ON i.id = l.id
     WHERE i.status = 'REGISTERED' GROUP BY l.depth ORDER BY l.depth`,
    [memberId],
  );
  res.json(200, { levels: levels.map(({ depth, total }) => ({ depth: Number(depth), total: Number(total) })), placements: await placementViews(memberId) });
});

capitalReadinessRouter.get(memberPath + '/programmes', requireAuth('member'), noStore, async (req, res) => {
  const memberId = await requireActiveMember(req);
  const rows = await all(
    'SELECT programme FROM capital_readiness_preferences WHERE member_id = ? ORDER BY programme',
    [memberId],
  );
  res.json(200, { preferences: rows.map(row => row.programme) });
});

capitalReadinessRouter.patch(memberPath + '/programmes/:programme', requireAuth('member'), noStore, async (req, res, params) => {
  const { programme } = params;
  const selected = req.body?.selected;
  if (!programmes.has(programme) || typeof selected !== 'boolean') {
    throw new HttpError(400, 'Choose a programme and set an interest preference');
  }
  if (selected) requirePilot();
  await atomic(async () => {
    const memberId = await requireActiveMember(req, true);
    let result;
    if (selected) {
      const interest = await get('SELECT status FROM capital_readiness_interest WHERE id = ?', [memberId]);
      if (interest?.status !== 'REGISTERED') {
        throw new HttpError(409, 'Register your interest before selecting a programme');
      }
      result = await run(
        `INSERT INTO capital_readiness_preferences (member_id, programme, created_ms) VALUES (?, ?, ?)
         ON CONFLICT (member_id, programme) DO NOTHING RETURNING member_id AS id`,
        [memberId, programme, Date.now()],
      );
    } else {
      result = await run(
        'DELETE FROM capital_readiness_preferences WHERE member_id = ? AND programme = ?',
        [memberId, programme],
      );
    }
    if (result.changes) {
      await audit(req.user.id, 'CAPITAL_READINESS_PREFERENCE_CHANGED', 'members', memberId, { programme, selected });
    }
  });
  res.json(200, { programme, selected });
});

capitalReadinessRouter.get('/api/admin/capital-readiness', requireAuth('staff', 'admin'), noStore, async (req, res) => {
  const counts = await all('SELECT status, COUNT(*) AS total FROM capital_readiness_interest GROUP BY status');
  const recent = await all(
    `SELECT m.member_code, i.status, i.updated_ms, s.member_code AS referrer_code
     FROM capital_readiness_interest i JOIN members m ON m.id = i.id
     LEFT JOIN members s ON s.id = i.referrer_id ORDER BY i.updated_ms DESC, i.id DESC LIMIT 50`,
  );
  const programmeTotals = await all(
    'SELECT programme, COUNT(*) AS total FROM capital_readiness_preferences GROUP BY programme',
  );
  const placementsByMember = new Map();
  if (recent.length) {
    const positions = await all(
      `SELECT m.member_code, p.model, p.ordinal, parent.member_code AS parent_code, p.branch
       FROM capital_readiness_placements p JOIN members m ON m.id = p.id
       LEFT JOIN members parent ON parent.id = p.parent_id
       WHERE m.member_code IN (${recent.map(() => '?').join(', ')}) ORDER BY p.model`,
      recent.map(record => record.member_code),
    );
    for (const { member_code, ...position } of positions) {
      if (!placementsByMember.has(member_code)) placementsByMember.set(member_code, []);
      placementsByMember.get(member_code).push({
        ...position, ordinal: Number(position.ordinal), branch: position.branch == null ? null : Number(position.branch),
      });
    }
  }
  res.json(200, {
    enabled: pilotEnabled(),
    programme_totals: Object.fromEntries(programmeTotals.map(({ programme, total }) => [programme, Number(total)])),
    totals: Object.fromEntries(counts.map(({ status, total }) => [status, Number(total)])),
    recent: recent.map(record => ({ ...record, placements: placementsByMember.get(record.member_code) || [] })),
  });
});
