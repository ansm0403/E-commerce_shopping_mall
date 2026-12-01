/**
 * MCP OAuth provider 통합 테스트 — **진짜 PostgreSQL + Redis**(docs/roadmap/ex-mcp-oauth.md 2단계).
 *
 * 왜 가짜 저장소로 안 하나: 0단계(웹 refresh 재사용 감지)에서 가짜 객체가 운영에서 불가능한 상태를 만들어 죽은 분기를 통과시켰다.
 * 여기 규칙 대부분(코드 1회 소비 · 가족 폐기 · 절대 수명 · 동시 갱신)은 저장소의 원자성에 기대므로 진짜 저장소로 확인한다.
 *
 * 실행(backend/): node ../node_modules/jest/bin/jest.js -c jest.integration.config.js mcp-oauth --runInBand
 * 전제: postgres 15432 + DB `shopping_mall_test`(스키마는 매번 dropSchema+synchronize) · Redis localhost:6379 의 **db 14**(매 테스트 flushdb).
 * CI 에서는 돌지 않는다 — CI 고정은 4단계 e2e(backend-e2e/src/security/mcp-oauth).
 */
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { DataSource, IsNull, Repository } from 'typeorm';
import Redis from 'ioredis';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError, InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { McpOAuthProvider } from './mcp-oauth.provider';
import { OAuthClientsStore } from './oauth-clients.store';
import { McpOAuthConfig, CLAUDE_CODE_CIMD_URL } from './oauth.config';
import { OAuthClientEntity } from './entity/oauth-client.entity';
import { OAuthRefreshTokenEntity } from './entity/oauth-refresh-token.entity';
import { UserModel } from '../user/entity/user.entity';
import { RoleEntity, Role } from '../user/entity/role.entity';
import { RefreshTokenEntity } from '../auth/entity/refresh-token.entity';
import { ROLE_DEMO_ENTITIES } from '../seed/role-demo.entities';
import { AuditService } from '../audit/audit.service';
import { RedisService } from '../intrastructure/redis/redis.service';
import { REDIS_CLIENT } from '../intrastructure/redis/redis.module';

const ISSUER = 'https://api.example.test/';
const RESOURCE = 'https://api.example.test/v1/admin/mcp';
const SECRET = 'mcp-oauth-integration-secret-0123456789abcdef';
const REDIRECT = 'http://localhost:51234/callback';
const config = {
  enabled: true,
  issuer: ISSUER,
  resource: RESOURCE,
  frontendUrl: 'https://shop.example.test',
  cimdClients: [CLAUDE_CODE_CIMD_URL],
  accessSecret: SECRET,
};
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

describe('McpOAuthProvider (진짜 Postgres + Redis)', () => {
  let module: TestingModule;
  let provider: McpOAuthProvider;
  let store: OAuthClientsStore;
  let redis: Redis;
  let jwt: JwtService;
  let dataSource: DataSource;
  let users: Repository<UserModel>;
  let roles: Repository<RoleEntity>;
  let tokens: Repository<OAuthRefreshTokenEntity>;
  const audit = { log: jest.fn().mockResolvedValue(undefined) };

  beforeAll(async () => {
    redis = new Redis({ host: process.env.REDIS_HOST || 'localhost', port: Number(process.env.REDIS_PORT) || 6379, db: 14 });
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'postgres',
          host: process.env.POSTGRES_HOST || 'localhost',
          port: Number(process.env.POSTGRES_PORT) || 15432,
          username: process.env.POSTGRES_USER || 'sangmoon',
          password: process.env.POSTGRES_PASSWORD || 'postgres',
          database: process.env.TEST_POSTGRES_DB || 'shopping_mall_test',
          entities: [...ROLE_DEMO_ENTITIES, RefreshTokenEntity, OAuthClientEntity, OAuthRefreshTokenEntity],
          synchronize: true,
          dropSchema: true,
        }),
        TypeOrmModule.forFeature([UserModel, RoleEntity, OAuthClientEntity, OAuthRefreshTokenEntity]),
        JwtModule.register({}),
      ],
      providers: [
        McpOAuthProvider,
        OAuthClientsStore,
        RedisService,
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: McpOAuthConfig, useValue: config },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    provider = module.get(McpOAuthProvider);
    store = module.get(OAuthClientsStore);
    jwt = module.get(JwtService);
    dataSource = module.get(DataSource);
    users = module.get(getRepositoryToken(UserModel));
    roles = module.get(getRepositoryToken(RoleEntity));
    tokens = module.get(getRepositoryToken(OAuthRefreshTokenEntity));
    for (const name of [Role.BUYER, Role.SELLER, Role.ADMIN]) await roles.save(roles.create({ name }));
  });

  afterAll(async () => {
    await redis.flushdb();
    redis.disconnect();
    await module?.close();
  });

  beforeEach(async () => {
    await redis.flushdb();
    await dataSource.query('DELETE FROM oauth_refresh_tokens');
    await dataSource.query('DELETE FROM oauth_clients');
    audit.log.mockClear();
  });

  // ─── 도우미 ───
  let seq = 0;
  async function createUser(opts: { role?: Role; isDemo?: boolean } = {}): Promise<UserModel> {
    seq += 1;
    const role = await roles.findOneByOrFail({ name: opts.role ?? Role.ADMIN });
    return users.save(users.create({ email: `oauth-it-${seq}-${Date.now()}@test.local`, password: 'x', nickName: `oauth${seq}`, phoneNumber: '01000000000', address: '서울', isEmailVerified: true, isDemo: opts.isDemo ?? false, roles: [role] } as Partial<UserModel>));
  }
  async function registerClient(redirect = REDIRECT): Promise<OAuthClientInformationFull> {
    return store.registerClient({ client_id: `client-${++seq}`, redirect_uris: [redirect], token_endpoint_auth_method: 'none', client_name: 'Claude Code (자칭)' } as OAuthClientInformationFull);
  }
  /** /authorize → (대기) → 동의 → code. 반환: code */
  async function authorizeAndApprove(client: OAuthClientInformationFull, user: UserModel, overrides: { scopes?: string[]; resource?: URL } = {}): Promise<string> {
    let location = '';
    const res = { redirect: (_status: number, url: string) => { location = url; } } as unknown as Response;
    await provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'challenge-abc', state: 'st', scopes: overrides.scopes, resource: overrides.resource ?? new URL(RESOURCE) }, res);
    const requestId = new URL(location).searchParams.get('request') as string;
    const back = (await provider.approveAuthorization(requestId, user.id)) as string;
    return new URL(back).searchParams.get('code') as string;
  }
  async function grant(client: OAuthClientInformationFull, user: UserModel) {
    const code = await authorizeAndApprove(client, user);
    await provider.challengeForAuthorizationCode(client, code);
    return provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT, new URL(RESOURCE));
  }
  const rowsOf = async (refreshToken: string) => {
    const row = await tokens.findOneByOrFail({ tokenHash: sha256(refreshToken) });
    return tokens.find({ where: { familyId: row.familyId }, order: { createdAt: 'ASC' } });
  };
  const reasons = () => audit.log.mock.calls.map(([e]) => e.metadata?.reason).filter(Boolean);

  // ─── 등록(D6) ───
  describe('클라이언트 등록', () => {
    it('루프백 redirect 만 받는다 — 비루프백·https·호스트 위장은 거절, 저장된 것은 그대로 돌아온다', async () => {
      for (const bad of ['https://evil.example/cb', 'http://evil.example/cb', 'http://localhost.evil.example/cb', 'myapp://cb']) {
        await expect(registerClient(bad)).rejects.toBeInstanceOf(InvalidClientMetadataError);
      }
      const ok = await registerClient('http://127.0.0.1:8080/callback');
      expect(await store.getClient(ok.client_id)).toMatchObject({ client_id: ok.client_id, redirect_uris: ['http://127.0.0.1:8080/callback'] });
    });
  });

  // ─── 인가 코드(D8) ───
  describe('인가 코드', () => {
    it('정상: 동의 → 코드 → challenge 그대로 → 토큰. refresh 는 해시만 저장된다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      expect(await provider.challengeForAuthorizationCode(client, code)).toBe('challenge-abc');
      const t = await provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT, new URL(RESOURCE));

      expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 900, scope: 'mcp:read' });
      const rows = await tokens.find({ where: { userId: user.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toBe(sha256(t.refresh_token as string));
      expect(JSON.stringify(rows)).not.toContain(t.refresh_token);
    });

    it('대기 요청: DCR 클라이언트는 확인된 출처가 없다(이름은 자칭) · 한 번 동의하면 같은 요청으로 다시 못 한다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      let location = '';
      await provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'c', scopes: [] }, { redirect: (_s: number, u: string) => { location = u; } } as unknown as Response);
      expect(location).toMatch(/^https:\/\/shop\.example\.test\/oauth\/consent\?request=/);
      const requestId = new URL(location).searchParams.get('request') as string;
      expect(await provider.getPendingAuthorization(requestId)).toMatchObject({ clientName: 'Claude Code (자칭)', verifiedHost: null, scopes: ['mcp:read'], resource: RESOURCE });
      expect(await provider.approveAuthorization(requestId, user.id)).toContain('code=');
      expect(await provider.approveAuthorization(requestId, user.id)).toBeNull();
    });

    it('거절: 지원하지 않는 scope · 다른 resource', async () => {
      const client = await registerClient();
      const res = { redirect: jest.fn() } as unknown as Response;
      await expect(provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'c', scopes: ['admin:write'] }, res)).rejects.toBeInstanceOf(InvalidScopeError);
      await expect(provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'c', resource: new URL('https://other.example/mcp') }, res)).rejects.toBeInstanceOf(InvalidTargetError);
    });

    it('비관리자·데모 관리자는 동의해도 코드가 나가지 않는다', async () => {
      const client = await registerClient();
      for (const user of [await createUser({ role: Role.BUYER }), await createUser({ isDemo: true })]) {
        let location = '';
        await provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'c' }, { redirect: (_s: number, u: string) => { location = u; } } as unknown as Response);
        await expect(provider.approveAuthorization(new URL(location).searchParams.get('request') as string, user.id)).rejects.toBeInstanceOf(InvalidGrantError);
      }
    });

    it('다른 클라이언트가 내민 코드 → 거절(challenge 단계에서)', async () => {
      const [a, b, user] = [await registerClient(), await registerClient(), await createUser()];
      const code = await authorizeAndApprove(a, user);
      await expect(provider.challengeForAuthorizationCode(b, code)).rejects.toBeInstanceOf(InvalidGrantError);
    });

    it('redirect_uri 가 인가 때와 다르면 거절', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      await expect(provider.exchangeAuthorizationCode(client, code, undefined, 'http://localhost:51234/other')).rejects.toBeInstanceOf(InvalidGrantError);
    });

    it('만료된 코드 → 거절, 가족 폐기는 없다(재사용 신호가 아니다)', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      await redis.del(`oauth:code:${sha256(code)}`); // TTL 만료와 같은 상태
      await expect(provider.challengeForAuthorizationCode(client, code)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).not.toContain('code_reuse');
    });

    it('코드 재사용 → 거절 + **그 코드로 발급한 가족 폐기**(D8): 먼저 바꾼 쪽의 refresh 도 죽는다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      await provider.challengeForAuthorizationCode(client, code);
      const first = await provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT);

      await expect(provider.challengeForAuthorizationCode(client, code)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('code_reuse');
      const rows = await rowsOf(first.refresh_token as string);
      expect(rows.every((r) => r.revokedReason === 'code_reuse')).toBe(true);
      await expect(provider.exchangeRefreshToken(client, first.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
    });

    it('같은 코드로 동시에 두 번 바꾸러 와도 토큰은 한 번만 나간다(꺼내면서 지우기)', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      const results = await Promise.allSettled([1, 2, 3].map(() => provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });
  });

  // ─── access token(D5) ───
  describe('access token', () => {
    it('검증 통과: aud=MCP · iss · typ=at+jwt · scope · 사용자', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t = await grant(client, user);
      const decoded = jwt.decode(t.access_token, { complete: true }) as { header: Record<string, unknown>; payload: Record<string, unknown> };
      expect(decoded.header).toMatchObject({ alg: 'HS256', typ: 'at+jwt' });
      expect(decoded.payload).toMatchObject({ iss: ISSUER, aud: RESOURCE, sub: String(user.id), client_id: client.client_id, scope: 'mcp:read', roles: ['admin'] });

      const info = await provider.verifyAccessToken(t.access_token);
      expect(info).toMatchObject({ clientId: client.client_id, scopes: ['mcp:read'], extra: { userId: user.id } });
      expect(info.resource?.href).toBe(RESOURCE);
    });

    it.each([
      ['typ 이 at+jwt 가 아니다(같은 키의 다른 JWT)', { header: { alg: 'HS256', typ: 'JWT' } }],
      ['aud 가 다른 리소스', { audience: 'https://api.example.test/v1/other' }],
      ['iss 가 다르다', { issuer: 'https://evil.example/' }],
      ['웹 JWT 비밀키로 서명', { secret: 'web-jwt-secret-is-different-0123456789' }],
    ])('거절: %s', async (_label, override) => {
      const token = jwt.sign(
        { client_id: 'c', scope: 'mcp:read', roles: ['admin'], jti: 'j' },
        { secret: SECRET, algorithm: 'HS256', expiresIn: 60, issuer: ISSUER, audience: RESOURCE, subject: '1', header: { alg: 'HS256', typ: 'at+jwt' }, ...override },
      );
      await expect(provider.verifyAccessToken(token)).rejects.toBeInstanceOf(InvalidTokenError);
    });
  });

  // ─── refresh 가족(D7·D12) ───
  describe('refresh 가족 회전', () => {
    it('회전: 새 쌍 · 같은 가족 · 옛 행은 usedAt · 가족 절대 만료는 그대로', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t1 = await grant(client, user);
      const t2 = await provider.exchangeRefreshToken(client, t1.refresh_token as string);
      expect(t2.refresh_token).not.toBe(t1.refresh_token);
      const rows = await rowsOf(t2.refresh_token as string);
      expect(rows).toHaveLength(2);
      expect(rows[0].usedAt).not.toBeNull();
      expect(rows[1].usedAt).toBeNull();
      expect(rows[1].familyExpiresAt.getTime()).toBe(rows[0].familyExpiresAt.getTime());
    });

    it('유예(10초) 안의 재사용 → 거절만, 가족은 산다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t1 = await grant(client, user);
      const t2 = await provider.exchangeRefreshToken(client, t1.refresh_token as string);
      await expect(provider.exchangeRefreshToken(client, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toEqual(['reuse_within_grace']);
      await expect(provider.exchangeRefreshToken(client, t2.refresh_token as string)).resolves.toHaveProperty('access_token');
    });

    it('유예 밖의 재사용 → **가족 전체 폐기**: 최신 토큰도 죽는다. 같은 사용자의 다른 가족은 산다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const other = await grant(client, user); // 다른 기기·다른 동의
      const t1 = await grant(client, user);
      const t2 = await provider.exchangeRefreshToken(client, t1.refresh_token as string);
      await dataSource.query(`UPDATE oauth_refresh_tokens SET "usedAt" = "usedAt" - interval '1 minute' WHERE "usedAt" IS NOT NULL`);

      await expect(provider.exchangeRefreshToken(client, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('reuse');
      await expect(provider.exchangeRefreshToken(client, t2.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      await expect(provider.exchangeRefreshToken(client, other.refresh_token as string)).resolves.toHaveProperty('access_token');
    });

    it('같은 refresh 동시 5건 → 새 쌍은 정확히 1건(3라운드)', async () => {
      // 풀을 먼저 데운다: 커넥션이 덜 열린 상태면 첫 요청이 기존 커넥션 하나로 조회→갱신을 다 끝내는 동안 나머지는 새 커넥션을
      // 기다려 **줄을 선다** — 조건부 UPDATE 를 지워도 통과하던 원인(변이 확인 M1). 운영처럼 커넥션이 열려 있어야 진짜로 겹친다.
      await Promise.all(Array.from({ length: 6 }, () => dataSource.query('SELECT pg_sleep(0.2)')));
      const [client, user] = [await registerClient(), await createUser()];
      for (let round = 0; round < 3; round++) {
        const t = await grant(client, user);
        const results = await Promise.allSettled(Array.from({ length: 5 }, () => provider.exchangeRefreshToken(client, t.refresh_token as string)));
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      }
      expect(await tokens.count({ where: { userId: user.id } })).toBe(6); // 라운드마다 처음 발급 1 + 회전 1
    });

    it('가족 절대 수명(90일) 초과 → 거절 + 가족 폐기(회전만 해서는 영원히 살 수 없다)', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t1 = await grant(client, user);
      await dataSource.query(`UPDATE oauth_refresh_tokens SET "familyExpiresAt" = now() - interval '1 second'`);
      await expect(provider.exchangeRefreshToken(client, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('family_expired');
    });

    it('갱신 때 역할을 DB 에서 다시 읽는다(D12): 관리자에서 내려가면 거절 + 가족 폐기', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t1 = await grant(client, user);
      user.roles = [await roles.findOneByOrFail({ name: Role.BUYER })];
      await users.save(user);
      await expect(provider.exchangeRefreshToken(client, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('not_admin');
    });

    it('다른 클라이언트가 내민 refresh → 거절 + 가족 폐기(새어 나간 토큰)', async () => {
      const [a, b, user] = [await registerClient(), await registerClient(), await createUser()];
      const t1 = await grant(a, user);
      await expect(provider.exchangeRefreshToken(b, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('client_mismatch');
      await expect(provider.exchangeRefreshToken(a, t1.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
    });

    it('원래 허락보다 넓은 scope 로 갱신 요청 → 거절', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t1 = await grant(client, user);
      await expect(provider.exchangeRefreshToken(client, t1.refresh_token as string, ['mcp:read', 'admin:write'])).rejects.toBeInstanceOf(InvalidScopeError);
    });
  });

  // ─── 폐기(RFC 7009 · D11) ───
  describe('폐기', () => {
    it('/revoke: 자기 refresh → 가족 폐기 · 남의 refresh → 무시 · access → 즉시 무효', async () => {
      const [a, b, user] = [await registerClient(), await registerClient(), await createUser()];
      const t = await grant(a, user);
      await provider.revokeToken(b, { token: t.refresh_token as string });
      await expect(provider.exchangeRefreshToken(a, t.refresh_token as string)).resolves.toHaveProperty('access_token');

      const t2 = await grant(a, user);
      await provider.revokeToken(a, { token: t2.refresh_token as string, token_type_hint: 'refresh_token' });
      await expect(provider.exchangeRefreshToken(a, t2.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);

      await provider.revokeToken(a, { token: t2.access_token, token_type_hint: 'access_token' });
      await expect(provider.verifyAccessToken(t2.access_token)).rejects.toBeInstanceOf(InvalidTokenError);
    });

    it('비밀번호 변경(D11): refresh 전부 폐기 + 기준 시각 이전 access 거절', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t = await grant(client, user);
      await provider.revokeAllForUser(user.id);
      await redis.setex(`sessions-revoked-at:${user.id}`, 900, String(Math.floor(Date.now() / 1000) + 1));
      await expect(provider.exchangeRefreshToken(client, t.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      await expect(provider.verifyAccessToken(t.access_token)).rejects.toBeInstanceOf(InvalidTokenError);
    });
  });

  // ─── CIMD(D6) ───
  describe('CIMD 허용 목록', () => {
    afterEach(() => jest.restoreAllMocks());
    const doc = (o: Record<string, unknown> = {}) => ({ client_id: CLAUDE_CODE_CIMD_URL, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none', ...o });
    const mockFetch = (body: unknown) => jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }) as never);

    it('허용 목록 밖 URL 은 가져오지도 않는다(SSRF 표면 없음)', async () => {
      const spy = mockFetch(doc());
      expect(await store.getClient('https://evil.example/client.json')).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    });

    it('허용 목록의 문서: client_id 일치·루프백·public 이면 받는다 → 대기 요청에 확인된 출처(claude.ai)', async () => {
      mockFetch(doc());
      const client = (await store.getClient(CLAUDE_CODE_CIMD_URL)) as OAuthClientInformationFull;
      expect(client).toMatchObject({ client_id: CLAUDE_CODE_CIMD_URL });
      let location = '';
      await provider.authorize(client, { redirectUri: 'http://localhost:43912/callback', codeChallenge: 'c' }, { redirect: (_s: number, u: string) => { location = u; } } as unknown as Response);
      expect(await provider.getPendingAuthorization(new URL(location).searchParams.get('request') as string)).toMatchObject({ verifiedHost: 'claude.ai' });
    });

    it.each([
      ['client_id 가 URL 과 다르다', { client_id: 'https://claude.ai/other' }],
      ['redirect 가 루프백이 아니다', { redirect_uris: ['https://evil.example/cb'] }],
      ['public client 가 아니다', { token_endpoint_auth_method: 'client_secret_post' }],
    ])('거절: %s', async (_label, override) => {
      (store as unknown as { cimdCache: Map<string, unknown> }).cimdCache.clear();
      mockFetch(doc(override));
      expect(await store.getClient(CLAUDE_CODE_CIMD_URL)).toBeUndefined();
    });

    it('문서가 16KB 를 넘으면 거절(큰 응답으로 서버를 붙잡아 두지 못하게)', async () => {
      (store as unknown as { cimdCache: Map<string, unknown> }).cimdCache.clear();
      mockFetch(doc({ padding: 'x'.repeat(17 * 1024) }));
      expect(await store.getClient(CLAUDE_CODE_CIMD_URL)).toBeUndefined();
    });

    it('가져오기 실패: 만료된 캐시가 있으면 그것을 쓰고(claude.ai 장애에도 로그인 유지), 없으면 거절', async () => {
      const cache = (store as unknown as { cimdCache: Map<string, { expires: number; client: unknown }> }).cimdCache;
      cache.clear();
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNRESET'));
      expect(await store.getClient(CLAUDE_CODE_CIMD_URL)).toBeUndefined();

      cache.set(CLAUDE_CODE_CIMD_URL, { expires: Date.now() - 1, client: doc() });
      expect(await store.getClient(CLAUDE_CODE_CIMD_URL)).toMatchObject({ client_id: CLAUDE_CODE_CIMD_URL });
    });
  });

  // ─── 엣지(2단계 뒤 보강) — 분기는 있는데 테스트가 없던 곳 ───
  describe('엣지', () => {
    it('DCR: redirect_uris 가 비어 있으면 거절', async () => {
      await expect(store.registerClient({ client_id: `client-${++seq}`, redirect_uris: [], token_endpoint_auth_method: 'none' } as unknown as OAuthClientInformationFull)).rejects.toBeInstanceOf(InvalidClientMetadataError);
    });

    it('resource·redirect_uri 생략(OAuth 2.1 허용): authorize 는 우리 MCP 로 보고, 교환은 redirect_uri 없이도 된다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      let location = '';
      await provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'c' }, { redirect: (_s: number, u: string) => { location = u; } } as unknown as Response);
      const requestId = new URL(location).searchParams.get('request') as string;
      expect(await provider.getPendingAuthorization(requestId)).toMatchObject({ resource: RESOURCE });
      const code = new URL((await provider.approveAuthorization(requestId, user.id)) as string).searchParams.get('code') as string;
      const t = await provider.exchangeAuthorizationCode(client, code);
      expect((await provider.verifyAccessToken(t.access_token)).resource?.href).toBe(RESOURCE);
    });

    it('resource 불일치: 코드 교환 때 다른 resource → 거절(audience 결속)', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      await expect(provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT, new URL('https://api.example.test/v1/other'))).rejects.toBeInstanceOf(InvalidTargetError);
    });

    it('resource 불일치: 갱신 때 다른 resource → 거절, 같은 resource 는 통과', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t = await grant(client, user);
      await expect(provider.exchangeRefreshToken(client, t.refresh_token as string, undefined, new URL('https://api.example.test/v1/other'))).rejects.toBeInstanceOf(InvalidTargetError);
      await expect(provider.exchangeRefreshToken(client, t.refresh_token as string, undefined, new URL(RESOURCE))).resolves.toHaveProperty('access_token');
    });

    it('refresh 개별 만료(30일) — 가족은 살아 있어도 그 토큰은 거절, 가족 폐기는 없다', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t = await grant(client, user);
      await dataSource.query(`UPDATE oauth_refresh_tokens SET "expiresAt" = now() - interval '1 second'`);
      await expect(provider.exchangeRefreshToken(client, t.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toEqual([]);
      expect(await tokens.count({ where: { userId: user.id, revokedAt: IsNull() } })).toBe(1);
    });

    it('동의 뒤 교환 전에 관리자에서 내려가면 교환 거절', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const code = await authorizeAndApprove(client, user);
      user.roles = [await roles.findOneByOrFail({ name: Role.BUYER })];
      await users.save(user);
      await expect(provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT)).rejects.toBeInstanceOf(InvalidGrantError);
    });

    it('발급 뒤 데모 계정이 되면 갱신 거절 + 가족 폐기(D12)', async () => {
      const [client, user] = [await registerClient(), await createUser()];
      const t = await grant(client, user);
      await users.update(user.id, { isDemo: true });
      await expect(provider.exchangeRefreshToken(client, t.refresh_token as string)).rejects.toBeInstanceOf(InvalidGrantError);
      expect(reasons()).toContain('not_admin');
    });

    it('만료된 access → 거절', async () => {
      const expired = jwt.sign(
        { client_id: 'c', scope: 'mcp:read', roles: ['admin'], jti: 'j', exp: Math.floor(Date.now() / 1000) - 10 },
        { secret: SECRET, algorithm: 'HS256', issuer: ISSUER, audience: RESOURCE, subject: '1', header: { alg: 'HS256', typ: 'at+jwt' } },
      );
      await expect(provider.verifyAccessToken(expired)).rejects.toBeInstanceOf(InvalidTokenError);
    });

    it('/revoke: 남의 access 는 무시한다(그대로 유효)', async () => {
      const [a, b, user] = [await registerClient(), await registerClient(), await createUser()];
      const t = await grant(a, user);
      await provider.revokeToken(b, { token: t.access_token, token_type_hint: 'access_token' });
      await expect(provider.verifyAccessToken(t.access_token)).resolves.toMatchObject({ clientId: a.client_id });
    });
  });
});
