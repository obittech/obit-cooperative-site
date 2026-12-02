import { randomBytes } from 'node:crypto';
import { all, atomic, get, run } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError, Router } from '../router.js';
import { audit } from '../utils/audit.js';

export const capitalReadinessRouter = new Router();
const noticeVersion = '2026-12-02';
const memberPath = '/api/me/capital-readiness';

function pilotEnabled() {
  return process.env.CAPITAL_READINESS_PILOT === 'true';
}

async function requireActiveMember(req, lock = false) {
  const member = await get(
    `SELECT id FROM members WHERE user_id = ? AND status = 'ACTIVE'`,
    [req.user.id],
  );
  if (!member) throw new HttpError(403, 'Active cooperative membership is required');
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
    invite_code: pilotEnabled() ? invite?.code ?? null : null,
    referred_members: Number(referred.total),
  });
});

capitalReadinessRouter.post(memberPath + '/invite', requireAuth('member'), noStore, async (req, res) => {
  requirePilot();
  const invite = await atomic(async () => {
    const id = await requireActiveMember(req, true);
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
         WHERE i.code = ? AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'`, [code],
      ) : null;
      if (code && (!invite || String(invite.id) === String(id))) {
        throw new HttpError(422, 'This invitation link is invalid for your account');
      }
      await run(
        `INSERT INTO capital_readiness_interest (id, referrer_id, status, notice_version, created_ms, updated_ms)
         VALUES (?, ?, 'REGISTERED', ?, ?, ?)`, [id, invite?.id ?? null, noticeVersion, now, now],
      );
    }
    await audit(req.user.id, 'CAPITAL_READINESS_INTEREST_REGISTERED', 'members', id, { noticeVersion });
  });
  res.json(200, { status: 'REGISTERED' });
});

capitalReadinessRouter.patch(memberPath + '/interest/withdraw', requireAuth('member'), noStore, async (req, res) => {
  await atomic(async () => {
    const id = await requireActiveMember(req, true);
    const result = await run(
      "UPDATE capital_readiness_interest SET status = 'WITHDRAWN', updated_ms = ? WHERE id = ? AND status = 'REGISTERED'",
      [Date.now(), id],
    );
    if (result.changes) await audit(req.user.id, 'CAPITAL_READINESS_INTEREST_WITHDRAWN', 'members', id);
  });
  res.json(200, { status: 'WITHDRAWN' });
});

capitalReadinessRouter.get('/api/admin/capital-readiness', requireAuth('staff', 'admin'), noStore, async (req, res) => {
  const counts = await all('SELECT status, COUNT(*) AS total FROM capital_readiness_interest GROUP BY status');
  const recent = await all(
    `SELECT m.member_code, i.status, i.updated_ms, s.member_code AS referrer_code
     FROM capital_readiness_interest i JOIN members m ON m.id = i.id
     LEFT JOIN members s ON s.id = i.referrer_id ORDER BY i.updated_ms DESC, i.id DESC LIMIT 50`,
  );
  res.json(200, {
    enabled: pilotEnabled(),
    totals: Object.fromEntries(counts.map(({ status, total }) => [status, Number(total)])),
    recent,
  });
});
