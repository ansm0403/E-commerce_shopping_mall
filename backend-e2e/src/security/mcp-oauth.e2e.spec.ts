import axios, { AxiosRequestConfig } from 'axios';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { cleanupE2eData, createDataSource, createUser, E2E_PASSWORD, makeEmails } from '../support/db';
import { resetLoginRateLimits } from '../support/redis';
import { login } from '../support/login';

/** 이 스펙 전용 계정 이름공간 */
const SUITE = 'mcp-oauth';
const emails = { ...makeEmails(SUITE), adminPw: `e2e-${SUITE}-admin-pw@test.local`, adminDemote: `e2e-${SUITE}-admin-demote@test.local` };

/**
 * MCP OAuth 2.1 — 전체 흐름과 거절 경우(docs/roadmap/ex-mcp-oauth.md 4단계). 이 스펙이 MCP 클라이언트(Claude Code) 역할을 한다.
 *
 * 전제: 백엔드가 `MCP_OAUTH_ENABLED=true`·`MCP_SERVER_ENABLED=true`·`MCP_OAUTH_ISSUER=http://localhost:4000`, jest 에도 같은
 * `MCP_OAUTH_ACCESS_SECRET`(위조 토큰 서명용). CI security-e2e 는 `E2E_EXPECT_MCP_OAUTH=true` 라 꺼진 서버면 **실패**한다.
 * 로컬에서 꺼진 서버로 돌리면 전부 건너뛴다(그 사실을 첫 테스트가 알린다).
 *
 * 고정하는 것:
 *   탐색 — 토큰 없는 MCP 401 + WWW-Authenticate(resource_metadata) · 보호 리소스·인가 서버 메타데이터 · 브라우저 출처의 /token 예비 요청 허용
 *   흐름 — 등록 → /authorize(동의 화면으로 302) → 동의 API 허용 → code → /token(PKCE) → MCP 도구 → 갱신 → MCP → /revoke → 갱신 불가
 *   거절 — 비루프백 등록 · PKCE 불일치 · 다른 클라이언트의 code · code 재사용(가족 폐기) · refresh 재사용(가족 폐기)
 *          · 웹 토큰으로 MCP 401 · MCP 토큰으로 웹 API 401 · aud/typ/만료/scope 변조 · 비밀번호 변경 뒤 · 관리자 박탈 즉시
 *   MCP 엣지 — OAuth 토큰으로도 배치 400 · GET 405
 */
describe('MCP OAuth 2.1 — 전체 흐름과 거절 (HTTP e2e)', () => {
  const ROOT = String(axios.defaults.baseURL).replace(/\/v1\/?$/, '');
  const PRM_URL = `${ROOT}/.well-known/oauth-protected-resource/v1/admin/mcp`;
  const RESOURCE = `${ROOT}/v1/admin/mcp`;
  const SECRET = process.env.MCP_OAUTH_ACCESS_SECRET ?? '';
  let enabled = false;
  let issuer = '';
  let ds: DataSource;
  const web: Record<'admin' | 'adminPw' | 'adminDemote', string> = { admin: '', adminPw: '', adminDemote: '' };
  const ids: Record<string, number> = {};
  let client: { client_id: string; redirect: string };
  let otherClient: { client_id: string; redirect: string };

  // ─── 클라이언트 쪽 도우미(Claude Code 가 하는 일) ───
  const b64url = (b: Buffer) => b.toString('base64url');
  const pkce = () => {
    const verifier = b64url(randomBytes(32));
    return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
  };
  const register = (redirect: string, name = `e2e-${SUITE}-client`) =>
    axios.post(`${ROOT}/register`, { client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  const token = (params: Record<string, string>) => axios.post(`${ROOT}/token`, new URLSearchParams(params));
  const mcp = (accessToken: string, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }, config: AxiosRequestConfig = {}) =>
    axios.post('/admin/mcp', body, { ...config, headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json, text/event-stream', ...(config.headers ?? {}) } });

  /** /authorize → 302 동의 화면 → 동의 API 허용 → code */
  async function authorizeAndApprove(c: { client_id: string; redirect: string }, challenge: string, approverWebToken = web.admin) {
    const state = b64url(randomBytes(16));
    const res = await axios.get(`${ROOT}/authorize`, {
      params: { response_type: 'code', client_id: c.client_id, redirect_uri: c.redirect, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'mcp:read', resource: RESOURCE },
      maxRedirects: 0,
    });
    expect(res.status).toBe(302);
    const consent = new URL(res.headers.location as string);
    expect(consent.pathname).toBe('/oauth/consent');
    const decision = await axios.post(`/oauth/requests/${consent.searchParams.get('request')}/decision`, { approve: true }, { headers: { Authorization: `Bearer ${approverWebToken}` } });
    expect(decision.status).toBe(200);
    const back = new URL(decision.data.redirectUrl);
    expect(back.searchParams.get('state')).toBe(state);
    return back.searchParams.get('code') as string;
  }

  async function grant(c = client, approverWebToken = web.admin) {
    const { verifier, challenge } = pkce();
    const code = await authorizeAndApprove(c, challenge, approverWebToken);
    const res = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: c.client_id, redirect_uri: c.redirect, resource: RESOURCE });
    expect(res.status).toBe(200);
    return { ...(res.data as { access_token: string; refresh_token: string; expires_in: number; scope: string }), code, verifier };
  }

  /** 우리 서버와 같은 키로 직접 서명한 access(변조 실험용) */
  function forge(overrides: { header?: object; payload?: object } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'at+jwt', ...overrides.header };
    const payload = { iss: issuer, aud: RESOURCE, sub: String(ids.admin), client_id: client.client_id, scope: 'mcp:read', roles: ['admin'], jti: randomUUID(), iat: now, exp: now + 600, ...overrides.payload };
    const enc = (o: object) => b64url(Buffer.from(JSON.stringify(o)));
    const signingInput = `${enc(header)}.${enc(payload)}`;
    return `${signingInput}.${b64url(createHmac('sha256', SECRET).update(signingInput).digest())}`;
  }

  /** 꺼진 서버(로컬)면 건너뛴다 — CI 는 beforeAll 이 먼저 실패시킨다 */
  const when = (name: string, fn: () => Promise<void>, timeout?: number) => it(name, async () => { if (enabled) await fn(); }, timeout);

  beforeAll(async () => {
    const prm = await axios.get(PRM_URL);
    enabled = prm.status === 200;
    if (!enabled) {
      if (process.env.E2E_EXPECT_MCP_OAUTH === 'true') throw new Error('E2E_EXPECT_MCP_OAUTH=true 인데 서버에 MCP OAuth 가 꺼져 있다(보호 리소스 메타데이터 404) — 백엔드 env 를 확인');
      return;
    }
    if (!SECRET) throw new Error('MCP_OAUTH_ACCESS_SECRET 이 jest env 에 없다 — 서버와 같은 값이 필요하다(변조 토큰 서명)');
    issuer = (await axios.get(`${ROOT}/.well-known/oauth-authorization-server`)).data.issuer;

    ds = createDataSource();
    await ds.initialize();
    await cleanupE2eData(ds, SUITE);
    await resetLoginRateLimits();
    ids.admin = await createUser(ds, { email: emails.admin, role: 'admin' });
    ids.adminPw = await createUser(ds, { email: emails.adminPw, role: 'admin' });
    ids.adminDemote = await createUser(ds, { email: emails.adminDemote, role: 'admin' });
    web.admin = (await login(emails.admin)).accessToken;
    web.adminPw = (await login(emails.adminPw)).accessToken;
    web.adminDemote = (await login(emails.adminDemote)).accessToken;

    const a = await register('http://127.0.0.1:51001/callback');
    const b = await register('http://localhost:51002/callback', `e2e-${SUITE}-other`);
    expect([a.status, b.status]).toEqual([201, 201]);
    client = { client_id: a.data.client_id, redirect: 'http://127.0.0.1:51001/callback' };
    otherClient = { client_id: b.data.client_id, redirect: 'http://localhost:51002/callback' };
  }, 60_000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    const userIds = Object.values(ids);
    if (userIds.length) await ds.query(`DELETE FROM oauth_refresh_tokens WHERE "userId" = ANY($1)`, [userIds]);
    await ds.query(`DELETE FROM oauth_clients WHERE metadata->>'client_name' LIKE $1`, [`e2e-${SUITE}-%`]);
    await cleanupE2eData(ds, SUITE);
    await ds.destroy();
  });

  it('서버 상태 — 꺼진 서버면 인가 서버 엔드포인트가 전부 없어야 하고(404), 이 스펙의 나머지는 건너뛴다', async () => {
    if (enabled) return;
    console.warn('[mcp-oauth e2e] 서버에 MCP OAuth 가 꺼져 있어 건너뛴다(MCP_OAUTH_ENABLED·MCP_SERVER_ENABLED·MCP_OAUTH_ACCESS_SECRET)');
    // 플래그 off 로 운영에 먼저 배포한다(5단계) — 그때 엔드포인트가 열려 있으면 안 된다
    expect((await axios.get(`${ROOT}/authorize`, { maxRedirects: 0 })).status).toBe(404);
    expect((await axios.post(`${ROOT}/token`, new URLSearchParams({ grant_type: 'authorization_code' }))).status).toBe(404);
    expect((await axios.post(`${ROOT}/register`, {})).status).toBe(404);
    expect((await axios.get(`${ROOT}/.well-known/oauth-authorization-server`)).status).toBe(404);
  });

  // ─── 탐색 ───
  when('탐색: 토큰 없는 MCP 401 + WWW-Authenticate(resource_metadata) → 보호 리소스 → 인가 서버 메타데이터', async () => {
    const res = await mcp('');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain(`resource_metadata="${PRM_URL}"`);

    const prm = await axios.get(PRM_URL);
    expect(prm.data).toMatchObject({ resource: RESOURCE, authorization_servers: [issuer], scopes_supported: ['mcp:read'] });
    const as = await axios.get(`${ROOT}/.well-known/oauth-authorization-server`);
    expect(as.data).toMatchObject({
      issuer,
      authorization_endpoint: `${ROOT}/authorize`,
      token_endpoint: `${ROOT}/token`,
      registration_endpoint: `${ROOT}/register`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
  });

  when('브라우저 출처의 /token 예비 요청은 허용(전역 CORS 앞에 붙였다 — 1단계: 뒤면 500)', async () => {
    const res = await axios.options(`${ROOT}/token`, { headers: { Origin: 'http://localhost:6274', 'Access-Control-Request-Method': 'POST' } });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  // ─── 정상 흐름 ───
  when('흐름: 등록 → 동의 → 토큰(at+jwt, aud=MCP) → MCP 도구 6개 → 갱신 → MCP → /revoke → 갱신 불가', async () => {
    const t = await grant();
    expect(t).toMatchObject({ expires_in: 900, scope: 'mcp:read' });
    const [header, payload] = t.access_token.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    expect(header).toMatchObject({ alg: 'HS256', typ: 'at+jwt' });
    expect(payload).toMatchObject({ iss: issuer, aud: RESOURCE, sub: String(ids.admin), client_id: client.client_id, scope: 'mcp:read' });

    const list = await mcp(t.access_token);
    expect(list.status).toBe(200);
    expect(list.data.result.tools.map((x: { name: string }) => x.name).sort()).toEqual(
      ['get_order_stats', 'get_product_info', 'get_sales_summary', 'query_audit_logs', 'summarize_inquiries', 'summarize_reviews'],
    );

    const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id, resource: RESOURCE });
    expect(r.status).toBe(200);
    expect(r.data.refresh_token).not.toBe(t.refresh_token);
    expect((await mcp(r.data.access_token)).status).toBe(200);

    expect((await axios.post(`${ROOT}/revoke`, new URLSearchParams({ token: r.data.refresh_token, token_type_hint: 'refresh_token', client_id: client.client_id }))).status).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: r.data.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
  });

  // ─── 인가 서버 거절 ───
  when('비루프백 redirect 등록 → 400(동의 피싱 방지, D6)', async () => {
    const res = await register('https://evil.example/cb', `e2e-${SUITE}-evil`);
    expect(res.status).toBe(400);
    expect(res.data.error).toBe('invalid_client_metadata');
  });

  when('PKCE 불일치 → invalid_grant(code 를 훔쳐도 verifier 없이는 못 바꾼다)', async () => {
    const { challenge } = pkce();
    const code = await authorizeAndApprove(client, challenge);
    const res = await token({ grant_type: 'authorization_code', code, code_verifier: pkce().verifier, client_id: client.client_id, redirect_uri: client.redirect });
    expect([res.status, res.data.error]).toEqual([400, 'invalid_grant']);
  });

  when('다른 클라이언트가 내민 code → invalid_grant', async () => {
    const { verifier, challenge } = pkce();
    const code = await authorizeAndApprove(client, challenge);
    const res = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: otherClient.client_id, redirect_uri: otherClient.redirect });
    expect([res.status, res.data.error]).toEqual([400, 'invalid_grant']);
  });

  when('code 재사용 → invalid_grant + 그 code 로 시작된 가족 폐기(먼저 바꾼 쪽의 refresh 도 죽는다, D8)', async () => {
    const t = await grant();
    const again = await token({ grant_type: 'authorization_code', code: t.code, code_verifier: t.verifier, client_id: client.client_id, redirect_uri: client.redirect });
    expect(again.data.error).toBe('invalid_grant');
    expect((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
  });

  when('refresh 재사용(유예 밖) → 가족 폐기: 최신 refresh 도 죽는다(D7)', async () => {
    const t = await grant();
    const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id });
    expect(r.status).toBe(200);
    // 유예(10초) 밖으로 — 회전 시각을 1분 당긴다
    await ds.query(`UPDATE oauth_refresh_tokens SET "usedAt" = "usedAt" - interval '1 minute' WHERE "tokenHash" = $1`, [createHash('sha256').update(t.refresh_token).digest('hex')]);
    expect((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
    expect((await token({ grant_type: 'refresh_token', refresh_token: r.data.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
  });

  // ─── 리소스 서버 경계 ───
  when('웹 관리자 토큰으로 MCP → 401 + WWW-Authenticate(헤더 형식 그대로 — OAuth 로 다시 시작하라는 신호)', async () => {
    const res = await mcp(web.admin);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer error="invalid_token", error_description="[^"]+", scope="mcp:read", resource_metadata="/);
  });

  when('MCP 토큰으로 웹 API → 401(키가 달라 구조적으로 무효, D5)', async () => {
    const t = await grant();
    for (const path of ['/admin/dashboard/kpi', '/admin/audit-logs', '/auth/me', '/admin/assistant/chat']) {
      const res = path === '/admin/assistant/chat' ? await axios.post(path, {}, { headers: { Authorization: `Bearer ${t.access_token}` } }) : await axios.get(path, { headers: { Authorization: `Bearer ${t.access_token}` } });
      expect([path, res.status]).toEqual([path, 401]);
    }
  });

  when('변조 토큰(같은 키로 서명): aud 다른 리소스 · typ=JWT · 만료 · iss 다름 → 401 / scope 없음 → 403 insufficient_scope', async () => {
    expect((await mcp(forge())).status).toBe(200); // 기준: 변조 없는 위조 토큰은 통과한다(키를 아는 쪽 = 서버 자신)
    const now = Math.floor(Date.now() / 1000);
    for (const [label, t] of [
      ['aud=다른 리소스', forge({ payload: { aud: `${ROOT}/v1/admin/other` } })],
      ['typ=JWT', forge({ header: { typ: 'JWT' } })],
      ['만료', forge({ payload: { iat: now - 1200, exp: now - 60 } })],
      ['iss 다름', forge({ payload: { iss: 'https://evil.example/' } })],
    ] as const) {
      expect([label, (await mcp(t)).status]).toEqual([label, 401]);
    }
    const noScope = await mcp(forge({ payload: { scope: '' } }));
    expect(noScope.status).toBe(403);
    expect(noScope.headers['www-authenticate']).toContain('error="insufficient_scope"');
  });

  when('비밀번호 변경 뒤 → MCP access 401 · refresh invalid_grant(D11 — 웹 세션과 함께 끊긴다)', async () => {
    const t = await grant(client, web.adminPw);
    expect((await mcp(t.access_token)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1100)); // "이전 발급분 거절"은 초 단위 비교
    const changed = await axios.patch('/users/me/password', { currentPassword: E2E_PASSWORD, newPassword: 'E2eChanged456!' }, { headers: { Authorization: `Bearer ${web.adminPw}` } });
    expect(changed.status).toBe(200);
    expect((await mcp(t.access_token)).status).toBe(401);
    expect((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
  }, 30_000);

  when('관리자에서 내려가면 access 가 살아 있어도 MCP 즉시 403(가드가 매 요청 DB 역할을 읽는다) · 갱신도 거절', async () => {
    const t = await grant(client, web.adminDemote);
    expect((await mcp(t.access_token)).status).toBe(200);
    await ds.query(`DELETE FROM user_roles WHERE user_id = $1`, [ids.adminDemote]);
    await ds.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = 'buyer'`, [ids.adminDemote]);
    expect((await mcp(t.access_token)).status).toBe(403);
    expect((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id })).data.error).toBe('invalid_grant');
  });

  when('MCP 엣지(OAuth 토큰으로도): JSON-RPC 배치 400 · GET 405', async () => {
    const t = await grant();
    expect((await mcp(t.access_token, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])).status).toBe(400);
    expect((await axios.get('/admin/mcp', { headers: { Authorization: `Bearer ${t.access_token}` } })).status).toBe(405);
  });

  // ─── HTTP 엣지(4단계 보강) — SDK 라우터를 거친 형식 오류와 고전적인 토큰 공격 ───
  describe('HTTP 엣지', () => {
    const authorizeParams = (overrides: Record<string, string | undefined> = {}) => {
      const base: Record<string, string | undefined> = {
        response_type: 'code', client_id: client.client_id, redirect_uri: client.redirect, code_challenge: pkce().challenge,
        code_challenge_method: 'S256', state: 'st-edge', scope: 'mcp:read', resource: RESOURCE, ...overrides,
      };
      return Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string>;
    };
    const authorizeRaw = (overrides: Record<string, string | undefined> = {}) =>
      axios.get(`${ROOT}/authorize`, { params: authorizeParams(overrides), maxRedirects: 0 });

    when('/authorize 리다이렉트 **전** 오류는 400 으로 끝난다 — 모르는 client · 등록 안 된 redirect · localhost↔127.0.0.1 바꿔치기(열린 리다이렉트 방지)', async () => {
      for (const [label, overrides] of [
        ['모르는 client_id', { client_id: 'no-such-client' }],
        ['등록 안 된 redirect(공격자 주소)', { redirect_uri: 'https://evil.example/cb' }],
        ['등록은 127.0.0.1 인데 localhost', { redirect_uri: client.redirect.replace('127.0.0.1', 'localhost') }],
        ['경로가 다름', { redirect_uri: client.redirect.replace('/callback', '/other') }],
      ] as const) {
        const res = await authorizeRaw(overrides);
        expect([label, res.status, res.headers.location]).toEqual([label, 400, undefined]);
      }
    });

    when('루프백은 포트만 달라도 허용(RFC 8252 — Claude Code 는 매번 포트가 다르다) → 동의 화면으로 302', async () => {
      const res = await authorizeRaw({ redirect_uri: 'http://127.0.0.1:51999/callback' });
      expect(res.status).toBe(302);
      expect(new URL(res.headers.location as string).pathname).toBe('/oauth/consent');
    });

    when('/authorize 리다이렉트 **후** 오류(우리 provider 가 거절): 잘못된 scope · 다른 resource → 등록된 루프백으로 error + state, code 없음', async () => {
      for (const [label, overrides, error] of [
        ['지원하지 않는 scope', { scope: 'admin:write' }, 'invalid_scope'],
        ['다른 resource', { resource: `${ROOT}/v1/admin/other` }, 'invalid_target'],
      ] as const) {
        const res = await authorizeRaw(overrides);
        expect([label, res.status]).toEqual([label, 302]);
        const back = new URL(res.headers.location as string);
        expect([label, `${back.origin}${back.pathname}`, back.searchParams.get('error'), back.searchParams.get('state')]).toEqual([label, client.redirect, error, 'st-edge']);
        expect(back.searchParams.has('code')).toBe(false);
      }
    });

    /**
     * SDK 형식 검사(zod)에서 떨어지는 오류 — **PKCE 없는 흐름은 code 가 절대 나가지 않는다**(보안 성질)는 지켜진다.
     * 다만 SDK 1.32.2 는 형식 검사를 통과한 뒤에야 state 를 읽어서, 이 오류들은 **state 없이** 돌려보낸다(RFC 6749 §4.1.2.1 은 state 를
     * 돌려주라고 한다 — SDK 의 규격 미준수, 노트 04 §7). Claude Code 는 항상 S256 PKCE 를 보내 이 경로를 타지 않는다.
     * 고치지 않고 현재 동작을 여기 고정한다 — SDK 를 올려 state 가 돌아오기 시작하면 이 단언이 알려 준다.
     */
    when('/authorize 형식 오류(SDK 가 거절): PKCE 누락 · plain · response_type=token → error, code 없음 — state 는 빠진다(SDK 한계)', async () => {
      for (const [label, overrides] of [
        ['PKCE 누락', { code_challenge: undefined, code_challenge_method: undefined }],
        ['PKCE plain', { code_challenge_method: 'plain' }],
        ['implicit(response_type=token)', { response_type: 'token' }],
      ] as const) {
        const res = await authorizeRaw(overrides);
        expect([label, res.status]).toEqual([label, 302]);
        const back = new URL(res.headers.location as string);
        expect([label, `${back.origin}${back.pathname}`, back.searchParams.get('error'), back.searchParams.has('code'), back.searchParams.get('state')]).toEqual([label, client.redirect, 'invalid_request', false, null]);
      }
    });

    when('/token 형식: 지원하지 않는 grant · 모르는 client · verifier 누락 · GET → 표준 오류', async () => {
      const unsupported = await token({ grant_type: 'password', username: 'a', password: 'b', client_id: client.client_id });
      expect([unsupported.status, unsupported.data.error]).toEqual([400, 'unsupported_grant_type']);
      const cc = await token({ grant_type: 'client_credentials', client_id: client.client_id });
      expect(cc.data.error).toBe('unsupported_grant_type');
      expect((await token({ grant_type: 'authorization_code', code: 'x', code_verifier: 'y', client_id: 'no-such-client' })).data.error).toBe('invalid_client');
      expect((await token({ grant_type: 'authorization_code', code: 'x', client_id: client.client_id })).data.error).toBe('invalid_request');
      expect((await axios.get(`${ROOT}/token`)).status).toBe(405);
    });

    when('/register 형식: redirect 누락 · fragment · javascript: 스킴 → 400', async () => {
      for (const body of [
        { client_name: `e2e-${SUITE}-bad`, token_endpoint_auth_method: 'none' },
        { client_name: `e2e-${SUITE}-bad`, redirect_uris: ['http://localhost:5000/cb#frag'], token_endpoint_auth_method: 'none' },
        { client_name: `e2e-${SUITE}-bad`, redirect_uris: ['javascript:alert(1)'], token_endpoint_auth_method: 'none' },
      ]) {
        const res = await axios.post(`${ROOT}/register`, body);
        expect([JSON.stringify(body.redirect_uris ?? null), res.status]).toEqual([JSON.stringify(body.redirect_uris ?? null), 400]);
      }
    });

    when('고전적인 JWT 공격: alg=none(서명 없음) · 서명 한 글자 변조 → 401', async () => {
      const valid = forge();
      const [h, p] = valid.split('.');
      const algNone = `${b64url(Buffer.from(JSON.stringify({ alg: 'none', typ: 'at+jwt' })))}.${p}.`;
      const sig = valid.split('.')[2];
      const tampered = `${h}.${p}.${sig.slice(0, -2)}${sig.slice(-2) === 'AA' ? 'AB' : 'AA'}`;
      expect((await mcp(algNone)).status).toBe(401);
      expect((await mcp(tampered)).status).toBe(401);
    });

    when('/revoke 한 access → MCP 즉시 401(jti 블랙리스트) · 같은 가족의 다른 access 는 영향 없음', async () => {
      const t = await grant();
      const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id });
      await axios.post(`${ROOT}/revoke`, new URLSearchParams({ token: t.access_token, token_type_hint: 'access_token', client_id: client.client_id }));
      expect((await mcp(t.access_token)).status).toBe(401);
      expect((await mcp(r.data.access_token)).status).toBe(200);
    });

    when('의도된 성질: refresh 로 새 access 를 받아도 **옛 access 는 만료(15분)까지 유효** — 무상태 JWT 의 대가(죽이려면 /revoke)', async () => {
      const t = await grant();
      const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id });
      expect(r.status).toBe(200);
      expect((await mcp(t.access_token)).status).toBe(200);
    });

    when('발급 뒤 데모 계정이 되면 MCP 403(DemoAccountGuard 가 DB 의 지금 값으로 판정)', async () => {
      const t = await grant();
      expect((await mcp(t.access_token)).status).toBe(200);
      await ds.query(`UPDATE users SET is_demo = true WHERE id = $1`, [ids.admin]);
      try {
        expect((await mcp(t.access_token)).status).toBe(403);
      } finally {
        await ds.query(`UPDATE users SET is_demo = false WHERE id = $1`, [ids.admin]);
      }
    });
  });
});
