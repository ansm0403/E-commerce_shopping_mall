/**
 * MCP OAuth 3단계 — 동의 화면을 실제 브라우저로 끝까지 걷는다(docs/learning/oauth/03-consent.md).
 *
 * 이 스크립트가 MCP 클라이언트(Claude Code 대신) 역할을 한다:
 *   DCR 등록(루프백 redirect) → PKCE → 브라우저로 /authorize → 동의 화면 → (로그인 안 됨) 로그인 → 동의 화면 복귀
 *   → axe(WCAG 2.1 A/AA) → "허용" → 콜백 서버로 code 도착 → /token 교환 → refresh 1회.  두 번째 흐름은 "거절" → access_denied.
 *
 * 전제: 백엔드 4000(MCP_OAUTH_ENABLED=true · FRONTEND_URL=http://localhost:3100 · CORS_ORIGINS 에 3100 · 마이그레이션된 DB)
 *       + 프론트 운영 빌드 3100(NEXT_PUBLIC_API_URL=/api). 관리자 계정은 ADMIN_EMAIL/ADMIN_PASSWORD(기본 e2e-consent-flow-admin@test.local).
 * 실행: node scripts/mcp-oauth/verify-consent-flow.mjs
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE_PATH = require.resolve('axe-core/axe.min.js');

const API = process.env.API ?? 'http://localhost:4000';
const SITE = process.env.SITE ?? 'http://localhost:3100';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'e2e-consent-flow-admin@test.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'E2eTest123!';
const RESOURCE = `${API}/v1/admin/mcp`;
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** 루프백 콜백 서버 — Claude Code 가 하는 일. 첫 요청의 쿼리를 돌려준다 */
function startCallbackServer() {
  return new Promise((resolve) => {
    let deliver;
    const received = new Promise((r) => (deliver = r));
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      res.end('<!doctype html><title>done</title><p>프로그램으로 돌아왔습니다.</p>');
      deliver(url.searchParams);
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, received, close: () => server.close() }));
  });
}

async function runFlow(browser, { approve }) {
  const cb = await startCallbackServer();
  const redirectUri = `http://127.0.0.1:${cb.port}/callback`;
  const reg = await (await fetch(`${API}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'consent-flow-check', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  })).json();

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));
  const authorize = new URL(`${API}/authorize`);
  Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'mcp:read', resource: RESOURCE })
    .forEach(([k, v]) => authorize.searchParams.set(k, v));

  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(authorize.href);
    // 로그인 안 돼 있으면 useRequireAuth 가 쿼리를 실어 /login?redirect= 로 보낸다
    await page.waitForURL(/\/login\?redirect=%2Foauth%2Fconsent%3Frequest%3D/, { timeout: 15000 });
    check(`[${approve ? '허용' : '거절'}] /authorize → 동의 화면 → 로그인으로(돌아올 주소 유지)`, true, new URL(page.url()).pathname);
    await page.getByLabel('이메일').fill(ADMIN_EMAIL);
    await page.getByLabel('비밀번호').fill(ADMIN_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/\/oauth\/consent\?request=/, { timeout: 15000 });
    await page.getByRole('heading', { name: 'MCP 클라이언트 연결 요청' }).waitFor({ timeout: 15000 });
    check(`[${approve ? '허용' : '거절'}] 로그인 뒤 동의 화면으로 복귀`, true);

    const text = await page.locator('section').innerText();
    check('확인되지 않은 앱(DCR) — 자칭 이름은 인용으로만', text.includes('확인되지 않은 앱') && text.includes('“consent-flow-check”'));
    check('코드가 갈 곳 = 이 PC 의 루프백', text.includes(`127.0.0.1:${cb.port}`));

    if (approve) {
      await page.addScriptTag({ path: AXE_PATH });
      const violations = await page.evaluate(async () => {
        const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] });
        return r.violations.map((v) => `${v.id}(${v.nodes.length})`);
      });
      check('axe WCAG 2.1 A/AA 위반 0', violations.length === 0, violations.join(', ') || '없음');
    }

    await page.getByRole('button', { name: approve ? '허용' : '거절' }).click();
    const params = await Promise.race([cb.received, new Promise((_, rej) => setTimeout(() => rej(new Error('콜백 시간 초과')), 15000))]);
    check(`[${approve ? '허용' : '거절'}] 브라우저가 루프백 콜백으로 이동, state 그대로`, params.get('state') === state);

    if (!approve) {
      check('거절 → error=access_denied, code 없음', params.get('error') === 'access_denied' && !params.has('code'));
      return;
    }

    const token = async (body) => (await fetch(`${API}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })).json();
    const t = await token({ grant_type: 'authorization_code', code: params.get('code'), code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirectUri, resource: RESOURCE });
    const [header, payload] = t.access_token.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    check('/token 교환 → access(at+jwt, aud=MCP) + refresh', header.typ === 'at+jwt' && payload.aud === RESOURCE && !!t.refresh_token, `scope=${t.scope} exp_in=${t.expires_in}`);
    const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: reg.client_id, resource: RESOURCE });
    check('refresh 회전 → 새 쌍', !!r.access_token && r.refresh_token !== t.refresh_token);
    // D8: 이미 쓴 code 가 다시 오면 "코드가 새어 누가 먼저 바꿨다"는 신호 → 그 code 로 시작된 가족 전체 폐기
    // (첫 실행에서 code 재사용을 refresh 보다 먼저 해 refresh 가 실패했다 — 결함이 아니라 이 규칙이 HTTP 로도 동작한 것)
    const again = await token({ grant_type: 'authorization_code', code: params.get('code'), code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirectUri });
    check('같은 code 재사용 → invalid_grant', again.error === 'invalid_grant');
    const afterReuse = await token({ grant_type: 'refresh_token', refresh_token: r.refresh_token, client_id: reg.client_id, resource: RESOURCE });
    check('code 재사용 뒤에는 최신 refresh 도 죽는다(가족 폐기, D8)', afterReuse.error === 'invalid_grant');
  } finally {
    cb.close();
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  await runFlow(browser, { approve: true });
  await runFlow(browser, { approve: false });
} catch (error) {
  check('흐름 완료', false, error.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exitCode = failed ? 1 : 0;
