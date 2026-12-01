import axios from 'axios';
import Redis from 'ioredis';
import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { cleanupE2eData, createDataSource, createUser, makeEmails } from '../support/db';
import { resetLoginRateLimits } from '../support/redis';
import { login } from '../support/login';

/** 이 스펙 전용 계정 이름공간 */
const SUITE = 'oauth-consent';
const emails = makeEmails(SUITE);
const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

/**
 * MCP OAuth 동의 API 의 HTTP 경계(docs/roadmap/ex-mcp-oauth.md 3단계, D9) — 프론트 `/oauth/consent` 가 부르는 두 라우트.
 *
 * `/authorize`(대기 요청을 만드는 쪽)는 MCP_OAUTH_ENABLED 가 켜져야 열려서, CI 처럼 꺼진 서버에서도 돌도록
 * **대기 요청을 Redis 에 직접 심는다**(provider.authorize 가 쓰는 것과 같은 키·모양). 토큰 교환까지의 전체 흐름은 4단계 스펙.
 *
 * 고정하는 것:
 *   · 토큰 없음 401(두 라우트)
 *   · 조회: 누구나(로그인) 보되 canApprove — 관리자 true / 구매자 not_admin / 데모 관리자 demo
 *   · 허용: 구매자·데모 관리자 403 이고 대기 요청은 그대로 남는다(남이 지우지 못한다)
 *   · 거절: 로그인한 누구나 → 루프백 redirect + error=access_denied + state 그대로
 *   · 관리자 허용 → 루프백 redirect + code + state, 같은 요청 두 번째 결정은 404(1회용)
 *   · 형식: id 가 43자 base64url 이 아니면 404 · approve 가 boolean 이 아니면 400 · 모르는 키 400(forbidNonWhitelisted)
 */
describe('MCP OAuth 동의 API 경계 (HTTP e2e)', () => {
  let ds: DataSource;
  let redis: Redis;
  const tokens: Record<'admin' | 'buyer' | 'demo', string> = { admin: '', buyer: '', demo: '' };
  const created: string[] = [];

  const plantPending = async (state = 'st-123') => {
    const id = randomBytes(32).toString('base64url');
    const pending = {
      clientId: 'e2e-consent-client',
      clientName: 'Claude Code (자칭)',
      verifiedHost: null,
      redirectUri: 'http://localhost:51234/callback',
      codeChallenge: 'challenge',
      state,
      scopes: ['mcp:read'],
      resource: 'http://localhost:4000/v1/admin/mcp',
      createdAt: Date.now(),
    };
    await redis.setex(`oauth:request:${id}`, 600, JSON.stringify(pending));
    created.push(id);
    return id;
  };
  const view = (id: string, token?: string) => axios.get(`/oauth/requests/${id}`, token ? auth(token) : {});
  const decide = (id: string, body: unknown, token?: string) => axios.post(`/oauth/requests/${id}/decision`, body, token ? auth(token) : {});

  beforeAll(async () => {
    ds = createDataSource();
    await ds.initialize();
    redis = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT) || 6379,
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB) || 0,
    });
    await cleanupE2eData(ds, SUITE);
    await resetLoginRateLimits();
    await createUser(ds, { email: emails.admin, role: 'admin' });
    await createUser(ds, { email: emails.buyer, role: 'buyer' });
    await createUser(ds, { email: emails.demoAdmin, role: 'admin', isDemo: true });
    tokens.admin = (await login(emails.admin)).accessToken;
    tokens.buyer = (await login(emails.buyer)).accessToken;
    tokens.demo = (await login(emails.demoAdmin)).accessToken;
  }, 60_000);

  afterAll(async () => {
    for (const id of created) await redis.del(`oauth:request:${id}`);
    // 관리자 허용이 남긴 인가 코드 키(oauth:code:<sha256>)는 5분 TTL 로 사라진다
    redis.disconnect();
    if (ds?.isInitialized) {
      await cleanupE2eData(ds, SUITE);
      await ds.destroy();
    }
  });

  it('토큰 없음 → 두 라우트 모두 401', async () => {
    const id = await plantPending();
    expect((await view(id)).status).toBe(401);
    expect((await decide(id, { approve: false })).status).toBe(401);
  });

  it('조회: 로그인한 누구나 내용을 보되 허용 가능 여부가 다르다', async () => {
    const id = await plantPending();
    const admin = await view(id, tokens.admin);
    expect(admin.status).toBe(200);
    expect(admin.data).toMatchObject({
      client: { claimedName: 'Claude Code (자칭)', verifiedHost: null },
      redirectHost: 'localhost:51234',
      scopes: [{ name: 'mcp:read' }],
      canApprove: true,
      blockedReason: null,
    });
    expect((await view(id, tokens.buyer)).data).toMatchObject({ canApprove: false, blockedReason: 'not_admin' });
    expect((await view(id, tokens.demo)).data).toMatchObject({ canApprove: false, blockedReason: 'demo' });
  });

  it('허용: 구매자·데모 관리자는 403 이고, 대기 요청은 그대로 남는다', async () => {
    const id = await plantPending();
    expect((await decide(id, { approve: true }, tokens.buyer)).status).toBe(403);
    expect((await decide(id, { approve: true }, tokens.demo)).status).toBe(403);
    expect(await redis.exists(`oauth:request:${id}`)).toBe(1);
    expect((await view(id, tokens.admin)).status).toBe(200);
  });

  it('거절: 로그인한 누구나 → 루프백으로 access_denied + state, 요청은 사라진다', async () => {
    const id = await plantPending('st-deny');
    const res = await decide(id, { approve: false }, tokens.buyer);
    expect(res.status).toBe(200);
    const url = new URL(res.data.redirectUrl);
    expect(url.origin).toBe('http://localhost:51234');
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('state')).toBe('st-deny');
    expect(url.searchParams.has('code')).toBe(false);
    expect((await view(id, tokens.admin)).status).toBe(404);
  });

  it('관리자 허용 → 루프백으로 code + state, 같은 요청 두 번째 결정은 404(1회용)', async () => {
    const id = await plantPending('st-ok');
    const res = await decide(id, { approve: true }, tokens.admin);
    expect(res.status).toBe(200);
    const url = new URL(res.data.redirectUrl);
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:51234/callback');
    expect(url.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')).toBe('st-ok');
    expect((await decide(id, { approve: true }, tokens.admin)).status).toBe(404);
    expect((await decide(id, { approve: false }, tokens.admin)).status).toBe(404);
  });

  it('형식: 이상한 id 404 · approve 가 boolean 아님 400 · 모르는 키 400 — 대기 요청은 건드리지 않는다', async () => {
    const id = await plantPending();
    for (const bad of ['short', 'x'.repeat(44), `${'a'.repeat(42)}!`]) {
      expect((await view(bad, tokens.admin)).status).toBe(404);
      expect((await decide(bad, { approve: false }, tokens.admin)).status).toBe(404);
    }
    // 전역 enableImplicitConversion 은 boolean 필드를 Boolean(값)으로 바꾼다 — 문자열 "false" 가 true(허용)가 되던 결함(DTO @Transform 으로 수정)
    expect((await decide(id, { approve: 'false' }, tokens.admin)).status).toBe(400);
    expect((await decide(id, { approve: 'yes' }, tokens.admin)).status).toBe(400);
    expect((await decide(id, { approve: 0 }, tokens.admin)).status).toBe(400);
    expect((await decide(id, {}, tokens.admin)).status).toBe(400);
    expect((await decide(id, { approve: true, userId: 1 }, tokens.admin)).status).toBe(400);
    expect(await redis.exists(`oauth:request:${id}`)).toBe(1);
  });
});
