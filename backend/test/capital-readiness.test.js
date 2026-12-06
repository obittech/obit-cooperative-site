import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

const testDirectory = mkdtempSync(join(tmpdir(), 'capital-readiness-'));
if (process.env.CAPITAL_TEST_POSTGRES_URL) {
  const local = new URL(process.env.CAPITAL_TEST_POSTGRES_URL);
  if (local.protocol !== 'postgres:' || local.hostname !== '127.0.0.1' ||
      local.pathname !== '/capital_readiness_test') {
    throw new Error('Capital Readiness tests require a dedicated loopback PostgreSQL database');
  }
  process.env.DB_ENGINE = 'postgres';
  process.env.DATABASE_URL = local.href;
  process.env.PGSSL = 'disable';
} else {
  process.env.DB_ENGINE = 'sqlite';
  process.env.DB_PATH = join(testDirectory, 'pilot.sqlite');
}
process.env.AUTH_TOKEN_SECRET = 'capital-readiness-tests-only';
process.env.CAPITAL_READINESS_SYNTHETIC = 'true';
process.env.CAPITAL_READINESS_PILOT = 'false';
const { migrate, closeDatabase, get, run } = await import('../src/db.js');
const { capitalReadinessRouter } = await import('../src/routes/capital-readiness.js');
const { issueToken } = await import('../src/utils/auth.js');
await migrate();
await migrate();
after(async () => {
  await closeDatabase();
  rmSync(testDirectory, { recursive: true, force: true });
});

async function account(role, status = 'ACTIVE', domain = 'example.invalid') {
  const unique = randomUUID();
  const email = `${unique}@${domain}`;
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

test('stored placement views spill over, preserve history, and agree with staff records', async () => {
  const base = '/api/me/capital-readiness';
  const staff = await account('staff');
  const sponsor = await account('member');
  const outsider = await account('member');
  const { notice_version } = await call('GET', base, sponsor);
  const register = (token, code) => call('POST', base + '/interest', token, { notice_version, invite_code: code });
  const readNetwork = token => call('GET', base + '/network', token);
  assert.deepEqual((await readNetwork(sponsor)).placements, { unilevel: [], binary: [], matrix: [], global: [] });

  process.env.CAPITAL_READINESS_SYNTHETIC = 'false';
  await assert.rejects(register(sponsor), { status: 409 });
  process.env.CAPITAL_READINESS_SYNTHETIC = 'true';
  await assert.rejects(register(await account('member', 'ACTIVE', 'example.com')), { status: 403 });
  await register(sponsor);
  const { code } = await call('POST', base + '/invite', sponsor);
  const recruits = await Promise.all(Array.from({ length: 5 }, () => account('member')));
  await Promise.all(recruits.map(token => register(token, code)));
  await Promise.all(recruits.map(token => register(token, code)));
  await register(outsider);
  const { placements, levels } = await readNetwork(sponsor);
  assert.deepEqual(levels, [{ depth: 1, total: 5 }]);
  const root = placements.unilevel[0].member_code;
  const children = placements.unilevel.slice(1).map(row => row.member_code);
  assert.deepEqual(placements.binary.map(row => row.parent_code), [null, root, root, children[0], children[0], children[1]]);
  assert.deepEqual(placements.matrix.map(row => row.parent_code), [null, root, root, root, children[0], children[0]]);
  assert.deepEqual(placements.global.map(row => row.member_code), [root, ...children]);
  assert.deepEqual(placements.global.map(row => row.ordinal - placements.global[0].ordinal), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual((await readNetwork(outsider)).placements.binary.map(row => row.depth), [0]);
  assert.deepEqual((await readNetwork(sponsor)).placements, placements);
  const sponsorId = (await get('SELECT id FROM members WHERE member_code = ?', [root])).id;
  const restarted = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { placementViews } from './src/routes/capital-placement.js';
    import { closeDatabase } from './src/db.js';
    console.log(JSON.stringify(await placementViews(Number(process.argv[1]))));
    await closeDatabase();
  `, String(sponsorId)], { encoding: 'utf8', cwd: new URL('../', import.meta.url) });
  assert.deepEqual(JSON.parse(restarted), placements);

  const replay = await account('member');
  await register(replay);
  const replayInvite = await call('POST', base + '/invite', replay);
  for (let index = 0; index < recruits.length; index++) await register(await account('member'), replayInvite.code);
  const shape = views => Object.fromEntries(Object.entries(views).map(([model, positions]) => [
    model, positions.map(position => [positions.findIndex(entry => entry.member_code === position.parent_code), position.depth, position.branch]),
  ]));
  assert.deepEqual(shape((await readNetwork(replay)).placements), shape(placements));


  for (const [model, view] of Object.entries(placements)) {
    const { recent } = await call('GET', '/api/admin/capital-readiness', staff);
    for (const position of view.slice(1)) {
      const entry = recent.find(record => record.member_code === position.member_code);
      assert.equal(entry.referrer_code, root);
      const stored = entry.placements.find(record => record.model === model);
      assert.equal(stored.ordinal, position.ordinal);
      assert.equal(stored.parent_code, position.parent_code);
      assert.equal(stored.branch, position.branch);
    }
  }

  const withdrawn = (await readNetwork(recruits[0])).placements.unilevel[0].member_code;
  await call('PATCH', base + '/interest/withdraw', recruits[0]);
  const history = (await readNetwork(sponsor)).placements.binary;
  assert.equal(history.find(row => row.member_code === withdrawn).status, 'WITHDRAWN');
  assert.deepEqual(history.map(({ status, ...row }) => row), placements.binary.map(({ status, ...row }) => row));
  await register(recruits[0]);
  assert.deepEqual((await readNetwork(sponsor)).placements.binary, placements.binary);
  const position = await get("SELECT id, ordinal FROM capital_readiness_placements WHERE model = 'binary' AND ordinal = ?", [placements.binary[1].ordinal]);
  await assert.rejects(run("UPDATE capital_readiness_placements SET parent_id = id, parent_ordinal = ordinal WHERE model = 'binary' AND id = ?", [position.id]));
  await assert.rejects(run("UPDATE capital_readiness_placements SET parent_id = -123 WHERE model = 'binary' AND id = ?", [position.id]));
  for (const table of ['transactions', 'ledger_entries', 'referral_bonuses']) {
    assert.equal(Number((await get(`SELECT COUNT(*) AS total FROM ${table}`)).total), 0);
  }
});
