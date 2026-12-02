import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.AUTH_TOKEN_SECRET = 'capital-readiness-tests-only';
process.env.CAPITAL_READINESS_PILOT = 'false';
const { migrate, closeDatabase, get, run } = await import('../src/db.js');
const { capitalReadinessRouter } = await import('../src/routes/capital-readiness.js');
const { issueToken } = await import('../src/utils/auth.js');
await migrate();
await migrate();
after(closeDatabase);

async function account(role, status = 'ACTIVE') {
  const unique = randomUUID();
  const email = `${unique}@example.invalid`;
  const user = await run('INSERT INTO users (email, role) VALUES (?, ?)', [email, role]);
  if (role === 'member') {
    const application = await run(
      'INSERT INTO member_applications (full_legal_name, email) VALUES (?, ?)', ['Test member', email],
    );
    await run(
      'INSERT INTO members (user_id, application_id, member_code, status) VALUES (?, ?, ?, ?)',
      [user.lastInsertRowid, application.lastInsertRowid, unique, status],
    );
  }
  return issueToken(await get('SELECT * FROM users WHERE id = ?', [user.lastInsertRowid]));
}

async function call(method, path, token, body = {}) {
  const { handlers, params } = capitalReadinessRouter.match(method, path);
  const req = { body, headers: { authorization: token ? `Bearer ${token}` : '' } };
  const res = { setHeader() {}, json(code, data) { this.code = code; this.data = data; } };
  for (const handler of handlers) await handler(req, res, params);
  assert.equal(res.code, 200);
  return res.data;
}

test('private pilot preserves attribution and never creates a payment or referral bonus', async () => {
  const memberPath = '/api/me/capital-readiness';
  const staffPath = '/api/admin/capital-readiness';
  const [sponsor, participant, suspended, staff] = await Promise.all([
    account('member'), account('member'), account('member', 'SUSPENDED'), account('staff'),
  ]);
  await assert.rejects(call('GET', memberPath), { status: 401 });
  await assert.rejects(call('GET', memberPath, suspended), { status: 403 });
  await assert.rejects(call('GET', staffPath, sponsor), { status: 403 });
  assert.equal((await call('GET', staffPath, staff)).enabled, false);
  assert.equal((await call('GET', memberPath, sponsor)).enabled, false);
  await assert.rejects(call('POST', memberPath + '/invite', sponsor), { status: 409 });

  process.env.CAPITAL_READINESS_PILOT = 'true';
  const { notice_version } = await call('GET', memberPath, sponsor);
  await assert.rejects(call('POST', memberPath + '/invite', sponsor), { status: 409 });
  await call('POST', memberPath + '/interest', sponsor, { notice_version });
  const [invite, duplicate] = await Promise.all([
    call('POST', memberPath + '/invite', sponsor),
    call('POST', memberPath + '/invite', sponsor),
  ]);
  assert.deepEqual(invite, duplicate);
  assert.match(invite.code, /^[a-f0-9]{32}$/);
  const interest = { notice_version, invite_code: invite.code };
  await assert.rejects(call('POST', memberPath + '/interest', participant, {}), { status: 400 });
  await assert.rejects(call('POST', memberPath + '/interest', participant, { ...interest, invite_code: '0'.repeat(32) }), { status: 422 });
  await Promise.all([
    call('POST', memberPath + '/interest', participant, interest),
    call('POST', memberPath + '/interest', participant, interest),
  ]);
  assert.equal((await call('GET', memberPath, sponsor)).referred_members, 1);
  const register = await call('GET', staffPath, staff);
  assert.equal(register.totals.REGISTERED, 2);
  assert.ok(register.recent.some(row => row.referrer_code));
  const thirdMember = await account('member');
  const participantInvite = await call('POST', memberPath + '/invite', participant);
  await call('POST', memberPath + '/interest', thirdMember, { notice_version, invite_code: participantInvite.code });
  assert.deepEqual((await call('GET', memberPath + '/network', sponsor)).levels, [
    { depth: 1, total: 1 }, { depth: 2, total: 1 },
  ]);
  assert.deepEqual((await call('GET', memberPath + '/network', thirdMember)).levels, []);
  const preference = memberPath + '/programmes/equipment';
  await Promise.all([
    call('PATCH', preference, participant, { selected: true }),
    call('PATCH', preference, participant, { selected: true }),
  ]);
  assert.deepEqual((await call('GET', memberPath + '/programmes', participant)).preferences, ['equipment']);
  assert.deepEqual((await call('GET', memberPath + '/programmes', sponsor)).preferences, []);
  assert.equal((await call('GET', staffPath, staff)).programme_totals.equipment, 1);

  process.env.CAPITAL_READINESS_PILOT = 'false';
  await assert.rejects(call('POST', memberPath + '/interest', participant, interest), { status: 409 });
  await call('PATCH', memberPath + '/interest/withdraw', participant);
  assert.equal((await call('GET', memberPath, sponsor)).referred_members, 0);
  assert.equal((await call('GET', staffPath, staff)).totals.WITHDRAWN, 1);
  assert.deepEqual((await call('GET', memberPath + '/programmes', participant)).preferences, []);
  assert.deepEqual((await call('GET', memberPath + '/network', sponsor)).levels, [{ depth: 2, total: 1 }]);

  process.env.CAPITAL_READINESS_PILOT = 'true';
  await call('POST', memberPath + '/interest', participant, { notice_version });
  assert.equal((await call('GET', memberPath, sponsor)).referred_members, 1);
  for (const table of ['transactions', 'ledger_entries', 'referral_bonuses']) {
    assert.equal(Number((await get(`SELECT COUNT(*) AS total FROM ${table}`)).total), 0);
  }
});
