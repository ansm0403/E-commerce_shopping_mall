import axios from 'axios';
import { DataSource } from 'typeorm';
import { cleanupE2eData, createDataSource, createUser, makeEmails } from '../support/db';
import { resetLoginRateLimits } from '../support/redis';
import { loginRaw } from '../support/login';

/** 이 스펙 전용 계정 이름공간 */
const SUITE = 'refresh-reuse';
const emails = makeEmails(SUITE);

const MOBILE = { 'X-Client': 'mobile' };
const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
const refreshCookieOf = (res: { headers: Record<string, unknown> }) =>
  (((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) => c.startsWith('refreshToken=')) ?? '')
    .split(';')[0];
const refreshWithCookie = (cookie: string) => axios.post('/auth/refresh', undefined, { headers: { Cookie: cookie } });
const refreshWithBody = (refreshToken: string) => axios.post('/auth/refresh', { refreshToken }, { headers: MOBILE });

/**
 * Refresh Token 재사용 감지 (HTTP e2e) — docs/roadmap/ex-mcp-oauth.md §5 0단계.
 *
 * 회전(rotation): refresh 를 쓰면 그 토큰은 폐기되고 새 토큰이 나간다. 그래서 **이미 회전된 토큰이 다시 오면**
 * "누군가 옛 토큰을 복사해 갔다"는 신호다 — 진짜 사용자와 공격자 중 누가 먼저 썼는지 서버는 모르므로
 * 그 사용자의 세션을 **전부** 끊는다(OAuth 2.1 §4.3.1 · RFC 9700 §4.14.2).
 *
 * 고정하는 것:
 *   · 회전된 토큰 재사용 → 401
 *   · 그 순간 같은 사용자의 다른 refresh(정상 후속 토큰 · 다른 기기)도 전부 401
 *   · 다른 기기의 access 토큰도 즉시 401(15분 만료를 기다리지 않는다 — 공격자가 막 받은 access 도 여기 해당)
 *   · audit_logs 에 TOKEN_REFRESH 실패 행(metadata.reason = token_reuse_detected)
 *   · 정상 회전 사슬(A→B→C)은 감지에 걸리지 않는다(오탐 없음)
 *
 * 재사용 직전에 DB 의 회전 시각(revokedAt)을 10분 앞으로 당긴다 — "회전 직후 몇 초 안의 중복 요청"
 * (응답 유실 후 재시도 등)을 오탐으로 봐 주는 유예를 두더라도, 이 스펙의 재사용은 그 밖에 있게 한다.
 */
describe('Refresh Token 재사용 감지 — 회전된 토큰이 다시 오면 전 세션 폐기 (HTTP e2e)', () => {
  let ds: DataSource;
  let userId: number;

  /** 웹 세션(쿠키) — 회전 대상 */
  let webCookie0: string; // 처음 로그인 때 받은 것 → 회전되어 "옛 토큰"이 된다
  let webCookie1: string; // 회전으로 받은 정상 후속 토큰
  /** 다른 기기(모바일, body) */
  let mobile: { accessToken: string; refreshToken: string };

  const backdateRotations = () =>
    ds.query(
      `UPDATE refresh_tokens SET "revokedAt" = "revokedAt" - interval '10 minutes' WHERE "userId" = $1 AND "isRevoked" = true`,
      [userId],
    );

  beforeAll(async () => {
    ds = createDataSource();
    await ds.initialize();
    await cleanupE2eData(ds, SUITE);
    await resetLoginRateLimits();

    userId = await createUser(ds, { email: emails.buyer, role: 'buyer' });
    webCookie0 = refreshCookieOf(await loginRaw(emails.buyer));
    const m = await loginRaw(emails.buyer, MOBILE);
    mobile = { accessToken: m.data.accessToken, refreshToken: m.data.refreshToken };
    expect(webCookie0).toMatch(/^refreshToken=./);
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await cleanupE2eData(ds, SUITE);
      await ds.destroy();
    }
  });

  it('정상 회전: 옛 쿠키로 refresh → 201 + 새 쿠키(다른 값)', async () => {
    const res = await refreshWithCookie(webCookie0);
    expect(res.status).toBe(201);
    webCookie1 = refreshCookieOf(res);
    expect(webCookie1).toMatch(/^refreshToken=./);
    expect(webCookie1).not.toBe(webCookie0);
  });

  it('정상 회전 사슬은 감지에 걸리지 않는다 — 후속 토큰으로 한 번 더 회전 → 201, 다른 기기도 그대로', async () => {
    const res = await refreshWithCookie(webCookie1);
    expect(res.status).toBe(201);
    webCookie1 = refreshCookieOf(res); // 사슬의 최신 토큰

    expect((await axios.get('/auth/me', auth(mobile.accessToken))).status).toBe(200);
    const reuseRows = await ds.query(
      `SELECT 1 FROM audit_logs WHERE "userId" = $1 AND action = 'TOKEN_REFRESH' AND metadata->>'reason' = 'token_reuse_detected'`,
      [userId],
    );
    expect(reuseRows).toHaveLength(0);
  });

  it('회전된 옛 토큰을 다시 보내면 401', async () => {
    await backdateRotations();
    // "이전 발급분 거절"(sessions-revoked-at)은 초 단위 비교다 — 다른 기기의 access 발급과 같은 초가 되지 않게 띄운다
    await new Promise((r) => setTimeout(r, 1100));

    const reuse = await refreshWithCookie(webCookie0);
    expect(reuse.status).toBe(401);
  });

  it('감사 로그: TOKEN_REFRESH 실패 행 — reason = token_reuse_detected', async () => {
    const rows = await ds.query(
      `SELECT success FROM audit_logs WHERE "userId" = $1 AND action = 'TOKEN_REFRESH' AND metadata->>'reason' = 'token_reuse_detected'`,
      [userId],
    );
    expect(rows).toEqual([{ success: false }]);
  });

  it('같은 사슬의 정상 후속 토큰도 401 — 공격자가 먼저 회전했다면 이것이 공격자의 토큰이다', async () => {
    expect((await refreshWithCookie(webCookie1)).status).toBe(401);
  });

  it('다른 기기의 refresh 도 401 — 이 사용자의 세션이 전부 끊긴다', async () => {
    expect((await refreshWithBody(mobile.refreshToken)).status).toBe(401);
    const live = await ds.query(`SELECT count(*)::int AS n FROM refresh_tokens WHERE "userId" = $1 AND "isRevoked" = false`, [userId]);
    expect(live).toEqual([{ n: 0 }]);
  });

  it('다른 기기의 access 토큰도 즉시 401 — 15분 만료를 기다리지 않는다', async () => {
    expect((await axios.get('/auth/me', auth(mobile.accessToken))).status).toBe(401);
  });

  it('다시 로그인하면 정상 — 감지는 계정을 잠그지 않는다', async () => {
    const again = await loginRaw(emails.buyer);
    expect((await axios.get('/auth/me', auth(again.data.accessToken))).status).toBe(200);
  });
});

/**
 * 같은 refresh 를 **동시에** 여러 번 보내면 새 토큰은 하나만 나가야 한다.
 * 검사(유효한가?)와 폐기(회전) 사이에 틈이 있으면 둘 다 검사를 통과해 세션이 갈라진다 —
 * 공격자가 훔친 토큰을 진짜 사용자와 같은 순간에 쓰면 감지 없이 자기 몫을 챙기는 길이다.
 */
describe('Refresh Token 동시 사용 — 한 토큰에서 새 토큰은 한 번만 (HTTP e2e)', () => {
  let ds: DataSource;
  let userId: number;
  let cookie: string;

  beforeAll(async () => {
    ds = createDataSource();
    await ds.initialize();
    userId = await createUser(ds, { email: emails.sellerB, role: 'buyer' });
    cookie = refreshCookieOf(await loginRaw(emails.sellerB));
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await cleanupE2eData(ds, SUITE);
      await ds.destroy();
    }
  });

  it('같은 쿠키로 동시 5건 → 201 은 정확히 1건, 살아 있는 refresh 도 1개', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => refreshWithCookie(cookie)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    const live = await ds.query(`SELECT count(*)::int AS n FROM refresh_tokens WHERE "userId" = $1 AND "isRevoked" = false`, [userId]);
    expect(live).toEqual([{ n: 1 }]);
  });
});
