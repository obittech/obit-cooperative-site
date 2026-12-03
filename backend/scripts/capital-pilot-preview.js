import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const password = process.env.CAPITAL_PREVIEW_PASSWORD;
if (!password || password.length < 24) throw new Error('Set a dedicated preview password');
if (process.env.DATABASE_URL || process.env.DB_PATH) throw new Error('Preview requires an isolated in-memory database');
Object.assign(process.env, {
  DB_ENGINE: 'sqlite',
  DB_PATH: ':memory:',
  AUTH_TOKEN_SECRET: randomBytes(32).toString('hex'),
  CAPITAL_READINESS_PILOT: 'true',
  CAPITAL_READINESS_SYNTHETIC: 'true',
});

const { migrate, get, run } = await import('../src/db.js');
const { issueToken } = await import('../src/utils/auth.js');
const { capitalReadinessRouter } = await import('../src/routes/capital-readiness.js');
const { sendJson } = await import('../src/router.js');
const base = '/api/me/capital-readiness';

async function account(index) {
  const code = 'TEST-COOP-' + index;
  const email = code.toLowerCase() + '@example.invalid';
  const user = await run('INSERT INTO users (email, role) VALUES (?, ?)', [email, 'member']);
  const application = await run(
    'INSERT INTO member_applications (full_legal_name, email) VALUES (?, ?)', [code, email],
  );
  await run(
    "INSERT INTO members (user_id, application_id, member_code, status) VALUES (?, ?, ?, 'ACTIVE')",
    [user.lastInsertRowid, application.lastInsertRowid, code],
  );
  return issueToken(await get('SELECT * FROM users WHERE id = ?', [user.lastInsertRowid]));
}

async function dispatch(route, req, res, token) {
  req.headers.authorization = 'Bearer ' + token;
  for (const handler of route.handlers) await handler(req, res, route.params);
}

async function fixture(method, path, token, body) {
  let result;
  await dispatch(capitalReadinessRouter.match(method, path), { headers: {}, body }, {
    setHeader() {},
    json(status, data) {
      if (status !== 200) throw new Error('Could not initialise preview');
      result = data;
    },
  }, token);
  return result;
}

await migrate();
const reviewer = await account(1);
const { notice_version } = await fixture('GET', base, reviewer);
await fixture('POST', base + '/interest', reviewer, { notice_version });
const { code } = await fixture('POST', base + '/invite', reviewer);
for (let index = 2; index <= 7; index++) {
  await fixture('POST', base + '/interest', await account(index), { notice_version, invite_code: code });
}

const assets = {
  '/capital/': ['capital/index.html', 'text/html'],
  '/capital/capital.js': ['capital/capital.js', 'text/javascript'],
  '/capital/network.mjs': ['capital/network.mjs', 'text/javascript'],
  '/capital/capital.css': ['capital/capital.css', 'text/css'],
  '/js/api.js': ['js/api.js', 'text/javascript'],
  '/assets/obit-logo.png': ['assets/obit-logo.png', 'image/png'],
};
const digest = value => createHash('sha256').update(value).digest();
const authorized = digest('Basic ' + Buffer.from('reviewer:' + password).toString('base64'));
const previewStyle = '#withdraw, #interest-form, #create-invite, #share-tools, button[data-programme] { display: none; }';
const previewScript = "window.OBIT_API_BASE = window.location.origin; sessionStorage.setItem('obit_member_token', 'preview');";
const backend = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://preview.invalid');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (pathname === '/health' && req.method === 'GET') { res.writeHead(200).end(); return; }
  if (!timingSafeEqual(authorized, digest(req.headers.authorization ?? ''))) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Capital Readiness synthetic preview"' }).end();
    return;
  }
  if (pathname === '/' && req.method === 'GET') {
    res.writeHead(302, { Location: '/capital/' }).end();
    return;
  }
  try {
    if (req.method === 'GET' && pathname === '/capital/preview.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' }).end(previewStyle);
      return;
    }
    if (req.method === 'GET' && pathname === '/js/config.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(previewScript);
      return;
    }
    if (req.method === 'GET' && Object.hasOwn(assets, pathname)) {
      const [file, type] = assets[pathname];
      const data = await readFile(new URL('../../frontend/' + file, import.meta.url));
      let body = data;
      if (pathname === '/js/api.js') {
        body = data.toString().replace(
          "if (accessToken) headers['Authorization']", "if (accessToken && accessToken !== 'preview') headers['Authorization']",
        );
      }
      if (pathname === '/capital/') {
        body = data.toString()
          .replace('</head>', '<link rel="stylesheet" href="/capital/preview.css"></head>')
          .replace('<h1>Capital Readiness</h1>', '<h1>Capital Readiness</h1><p>Read-only preview with synthetic member records.</p>');
      }
      res.writeHead(200, { 'Content-Type': type }).end(body);
      return;
    }
    // The preview only serves reads. The regular authenticated API is exercised in the acceptance suite.
    if (req.method === 'GET' && [base, base + '/network', base + '/programmes'].includes(pathname)) {
      res.json = (status, data) => sendJson(res, status, data);
      await dispatch(capitalReadinessRouter.match(req.method, pathname), req, res, reviewer);
      return;
    }
    sendJson(res, 404, { error: 'Unavailable in the synthetic preview' });
  } catch (error) {
    sendJson(res, error.status ?? 500, { error: 'Preview request failed' });
  }
});
backend.listen(Number(process.env.PORT || 4000), '0.0.0.0');
