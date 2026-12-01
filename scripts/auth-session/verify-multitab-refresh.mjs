/**
 * 다중 탭 동시 갱신이 refresh 재사용으로 오인되지 않는지 확인 (docs/learning/oauth/00-refresh-reuse-detection.md).
 *
 * 한 브라우저(쿠키 공유)에서 탭 둘을 열고, 두 탭의 access 토큰을 동시에 무효로 만든 뒤 **동시에 새로고침**한다.
 * 두 탭이 거의 같은 순간 401 → /api/auth/refresh 로 간다. 그 뒤 감사 로그를 센다.
 *
 *   · locks   : 지금 코드 그대로(Web Locks 로 탭 간 갱신 직렬화) — 기대: 재사용 기록 0, 두 탭 모두 로그인 유지
 *   · nolock  : navigator.locks 를 지운 대조군(Web Locks 미지원 브라우저 흉내) — 두 탭이 같은 쿠키를 동시에 보낸다
 *
 * access 토큰을 무효로 만드는 방법: 로그인 1초 뒤 Redis `sessions-revoked-at:<userId>` = 지금(초).
 * verifyAccessToken 이 그 이전 발급분만 거절하므로, 클라이언트는 손대지 않고 "access 만료"와 같은 상황이 된다
 * (refresh 는 이 값을 보지 않는다).
 *
 * 전제: 백엔드 4000 · 프론트 운영 빌드 3100(`NEXT_PUBLIC_API_URL=/api`, `next start -p 3100`) · 로컬 postgres/redis.
 * 계정은 e2e-multitab- 접두로 만들고 끝나면 지운다. 실행: `node scripts/auth-session/verify-multitab-refresh.mjs [locks|nolock|both]`
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resetLoginRateLimits } from '../buyer-flow/lib.mjs';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
require('dotenv').config({ path: join(ROOT, '.env') });
const { chromium } = require('playwright');
const { Client } = require('pg');
const bcrypt = require('bcrypt');
const Redis = require('ioredis');

const SITE = process.env.SITE ?? 'http://localhost:3100';
const EMAIL = 'e2e-multitab-buyer@test.local';
const PASSWORD = 'E2eTest123!';
const mode = process.argv[2] ?? 'both';

const db = new Client({
  host: process.env.POSTGRES_HOST || 'localhost',
  port: Number(process.env.POSTGRES_PORT) || 5432,
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  database: process.env.POSTGRES_DB,
});
const redis = new Redis({
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
  db: Number(process.env.REDIS_DB) || 0,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cleanup() {
  const ids = (await db.query(`SELECT id FROM users WHERE email = $1`, [EMAIL])).rows.map((r) => r.id);
  if (ids.length === 0) return;
  await db.query(`DELETE FROM refresh_tokens WHERE "userId" = ANY($1)`, [ids]);
  await db.query(`DELETE FROM audit_logs WHERE "userId" = ANY($1)`, [ids]);
  // /my 화면이 빈 장바구니를 만든다(헤더 장바구니 수)
  await db.query(`DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id = ANY($1))`, [ids]);
  await db.query(`DELETE FROM carts WHERE user_id = ANY($1)`, [ids]);
  await db.query(`DELETE FROM user_roles WHERE user_id = ANY($1)`, [ids]);
  await db.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
}

async function createBuyer() {
  const hash = await bcrypt.hash(PASSWORD, 10);
  const { rows } = await db.query(
    `INSERT INTO users (email, password, "nickName", "phoneNumber", address, "isEmailVerified", is_demo)
     VALUES ($1, $2, 'e2e-multitab', '01000000000', '서울시 테스트구', true, false) RETURNING id`,
    [EMAIL, hash],
  );
  await db.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = 'buyer'`, [rows[0].id]);
  return rows[0].id;
}

async function runOnce(label, { disableLocks }) {
  await cleanup();
  await resetLoginRateLimits();
  const userId = await createBuyer();

  const browser = await chromium.launch();
  const context = await browser.newContext();
  if (disableLocks) {
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined, configurable: true });
    });
  }

  try {
    // 로그인 유지(rememberMe) — access 토큰이 localStorage 에 있어야 두 탭이 같은 토큰을 본다
    const a = await context.newPage();
    await a.goto(`${SITE}/login`);
    await a.getByLabel('이메일').fill(EMAIL);
    await a.getByLabel('비밀번호').fill(PASSWORD);
    await a.locator('input[name="rememberMe"]').check({ force: true });
    await Promise.all([a.waitForURL((u) => !u.pathname.startsWith('/login')), a.locator('form button[type="submit"]').click()]);

    const b = await context.newPage();
    await Promise.all([a.goto(`${SITE}/my`), b.goto(`${SITE}/my`)]);
    await a.waitForLoadState('networkidle');
    await b.waitForLoadState('networkidle');

    // access 토큰 무효화 → 두 탭 동시 새로고침
    await sleep(1100);
    await redis.setex(`sessions-revoked-at:${userId}`, 900, String(Math.floor(Date.now() / 1000)));
    const refreshes = [];
    for (const p of [a, b]) {
      p.on('response', (r) => {
        if (r.url().endsWith('/api/auth/refresh')) refreshes.push(r.status());
      });
    }
    await Promise.all([a.reload(), b.reload()]);
    await Promise.all([a.waitForLoadState('networkidle'), b.waitForLoadState('networkidle')]);
    await sleep(1500);

    const audit = (
      await db.query(
        `SELECT success, metadata->>'reason' AS reason FROM audit_logs WHERE "userId" = $1 AND action = 'TOKEN_REFRESH' ORDER BY id`,
        [userId],
      )
    ).rows;
    const result = {
      label,
      refreshResponses: refreshes,
      auditRefreshOk: audit.filter((r) => r.success).length,
      auditReuseWithinGrace: audit.filter((r) => r.reason === 'token_reuse_within_grace').length,
      auditReuseDetected: audit.filter((r) => r.reason === 'token_reuse_detected').length,
      tabA: new URL(a.url()).pathname,
      tabB: new URL(b.url()).pathname,
    };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    await browser.close();
    await redis.del(`sessions-revoked-at:${userId}`);
    await cleanup();
  }
}

try {
  await db.connect();
  const results = [];
  if (mode === 'locks' || mode === 'both') results.push(await runOnce('locks', { disableLocks: false }));
  if (mode === 'nolock' || mode === 'both') results.push(await runOnce('nolock', { disableLocks: true }));

  const locks = results.find((r) => r.label === 'locks');
  if (locks) {
    const ok = locks.auditReuseWithinGrace === 0 && locks.auditReuseDetected === 0 && locks.tabA === '/my' && locks.tabB === '/my';
    console.log(ok ? 'PASS: Web Locks 경로 — 재사용 기록 0, 두 탭 모두 로그인 유지' : 'FAIL: Web Locks 경로에서 재사용/로그아웃 발생');
    process.exitCode = ok ? 0 : 1;
  }
} finally {
  await db.end();
  redis.disconnect();
}
