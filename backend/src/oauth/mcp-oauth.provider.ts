import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { IsNull, Repository } from 'typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { OAuthClientsStore } from './oauth-clients.store';
import { OAuthRefreshTokenEntity, OAuthRevokeReason } from './entity/oauth-refresh-token.entity';
import { McpOAuthConfig } from './oauth.config';
import { currentOAuthRequestContext } from './oauth-request-context';
import { RedisService } from '../intrastructure/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entity/audit-log.entity';
import { UserModel } from '../user/entity/user.entity';
import { Role } from '../user/entity/role.entity';

/** 동의를 기다리는 /authorize 요청(Redis, 10분) — 3단계 동의 화면이 읽는다 */
export interface PendingAuthorization {
  clientId: string;
  clientName: string | null;
  /** CIMD 면 client_id URL 의 호스트 — 동의 화면이 "확인된 출처"로 보여 줄 수 있는 유일한 신원 */
  verifiedHost: string | null;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource: string;
  createdAt: number;
}

interface CodeRecord {
  clientId: string;
  userId: number;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
}

/** access token(RFC 9068) 클레임 — 헤더 typ 은 at+jwt */
interface McpAccessClaims {
  iss: string;
  aud: string;
  sub: string;
  client_id: string;
  scope: string;
  roles: string[];
  jti: string;
  iat: number;
  exp: number;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const keys = {
  request: (id: string) => `oauth:request:${id}`,
  code: (code: string) => `oauth:code:${sha256(code)}`,
  usedCode: (code: string) => `oauth:code-used:${sha256(code)}`,
  revokedJti: (jti: string) => `oauth-jti:${jti}`,
};

/**
 * MCP OAuth 인가 서버의 저장·발급 로직 — SDK `mcpAuthRouter` 가 부른다(docs/roadmap/ex-mcp-oauth.md §3·§4).
 *
 * SDK 가 해 주는 것: 요청 형식 · PKCE S256 대조(challengeForAuthorizationCode 로 challenge 를 받아 간다) · 루프백 포트 완화 · 레이트리밋.
 * 여기서 하는 것(SDK 가 안 한다 — 1단계 노트 §4-2): 코드↔클라이언트 · redirect_uri 일치 · 코드 1회용 + 재사용 시 그 코드의 가족 폐기(D8) ·
 * resource(audience) · refresh 가족 회전·재사용 감지·절대 수명(D7) · 갱신 때 역할 재확인(D12) · 폐기(RFC 7009) · 감사 로그.
 */
@Injectable()
export class McpOAuthProvider implements OAuthServerProvider {
  constructor(
    readonly clientsStore: OAuthClientsStore,
    @InjectRepository(OAuthRefreshTokenEntity) private readonly refreshTokens: Repository<OAuthRefreshTokenEntity>,
    @InjectRepository(UserModel) private readonly users: Repository<UserModel>,
    private readonly redis: RedisService,
    private readonly jwt: JwtService,
    private readonly config: McpOAuthConfig,
    private readonly audit: AuditService,
  ) {}

  // ───────────── /authorize → 동의 대기(3단계 화면이 이어받는다) ─────────────

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const pending = this.toPending(client, params);
    const requestId = randomToken();
    await this.redis.setCache(keys.request(requestId), pending, McpOAuthConfig.REQUEST_TTL_SECONDS);
    res.redirect(302, `${this.config.frontendUrl}/oauth/consent?request=${encodeURIComponent(requestId)}`);
  }

  getPendingAuthorization(requestId: string): Promise<PendingAuthorization | null> {
    return this.redis.getCache<PendingAuthorization>(keys.request(requestId));
  }

  /**
   * 동의("허용") → 일회용 인가 코드. 대기 요청은 꺼내면서 지운다(같은 요청으로 코드 두 개 불가).
   * 역할 확인은 동의 API 의 가드가 먼저 하지만(D9), 토큰의 주인이 될 사용자라 여기서도 확인한다.
   * @returns 클라이언트의 redirect_uri 로 보낼 주소(code·state)
   */
  async approveAuthorization(requestId: string, userId: number): Promise<string | null> {
    const pending = await this.redis.takeCache<PendingAuthorization>(keys.request(requestId));
    if (!pending) return null;
    if (!(await this.loadAllowedUser(userId))) throw new InvalidGrantError('user is not allowed to authorize MCP access');

    const code = randomToken();
    const record: CodeRecord = { clientId: pending.clientId, userId, redirectUri: pending.redirectUri, codeChallenge: pending.codeChallenge, scopes: pending.scopes, resource: pending.resource };
    await this.redis.setCache(keys.code(code), record, McpOAuthConfig.CODE_TTL_SECONDS);
    await this.log(AuditAction.OAUTH_CODE_ISSUED, userId, { clientId: pending.clientId });

    const target = new URL(pending.redirectUri);
    target.searchParams.set('code', code);
    if (pending.state !== undefined) target.searchParams.set('state', pending.state);
    return target.href;
  }

  /** 동의 거절 → redirect_uri?error=access_denied */
  async denyAuthorization(requestId: string): Promise<string | null> {
    const pending = await this.redis.takeCache<PendingAuthorization>(keys.request(requestId));
    if (!pending) return null;
    const target = new URL(pending.redirectUri);
    target.searchParams.set('error', 'access_denied');
    if (pending.state !== undefined) target.searchParams.set('state', pending.state);
    return target.href;
  }

  // ───────────── /token — authorization_code ─────────────

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const record = await this.redis.getCache<CodeRecord>(keys.code(code));
    if (!record) {
      // SDK 는 교환 전에 이 함수부터 부른다 — 코드 재사용(D8)은 여기서 먼저 잡힌다
      await this.revokeFamilyOfUsedCode(code, client.client_id);
      throw new InvalidGrantError('invalid or expired authorization code');
    }
    if (record.clientId !== client.client_id) throw new InvalidGrantError('authorization code was not issued to this client');
    return record.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _codeVerifier?: string, // PKCE 는 SDK 가 이미 대조했다(skipLocalPkceValidation 아님)
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // 꺼내면서 지운다 — 같은 코드로 동시에 두 번 바꾸러 와도 하나만 레코드를 받는다
    const record = await this.redis.takeCache<CodeRecord>(keys.code(code));
    if (!record) {
      await this.revokeFamilyOfUsedCode(code, client.client_id);
      throw new InvalidGrantError('invalid or expired authorization code');
    }
    if (record.clientId !== client.client_id) throw new InvalidGrantError('authorization code was not issued to this client');
    // OAuth 2.1 은 토큰 요청의 redirect_uri 를 생략할 수 있다 — 보냈다면 인가 때와 정확히 같아야 한다
    if (redirectUri !== undefined && redirectUri !== record.redirectUri) throw new InvalidGrantError('redirect_uri does not match the authorization request');
    if (resource && resource.href !== record.resource) throw new InvalidTargetError('resource does not match the authorization request');

    const user = await this.loadAllowedUser(record.userId);
    if (!user) throw new InvalidGrantError('user is no longer allowed');

    const familyId = randomUUID();
    // 코드 → 가족을 코드 수명보다 길게 남긴다: 이 코드가 다시 오면(새어 나가 누가 먼저 바꿨다는 신호) 이 가족을 폐기(D8)
    await this.redis.setCache(keys.usedCode(code), { familyId }, McpOAuthConfig.USED_CODE_TTL_SECONDS);

    const familyExpiresAt = new Date(Date.now() + McpOAuthConfig.FAMILY_TTL_SECONDS * 1000);
    const tokens = await this.issueTokens(user, client.client_id, record.scopes, record.resource, familyId, familyExpiresAt);
    await this.log(AuditAction.OAUTH_TOKEN_ISSUED, user.id, { clientId: client.client_id, familyId });
    return tokens;
  }

  // ───────────── /token — refresh_token (D7·D12) ─────────────

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const row = await this.refreshTokens.findOne({ where: { tokenHash: sha256(refreshToken) } });
    if (!row) throw new InvalidGrantError('invalid refresh_token');

    if (row.clientId !== client.client_id) {
      // 다른 클라이언트가 내밀었다 = 토큰이 새어 나갔다
      await this.revokeFamily(row, 'client_mismatch', { presentedBy: client.client_id });
      throw new InvalidGrantError('invalid refresh_token');
    }
    if (row.revokedAt) throw new InvalidGrantError('refresh_token revoked');
    if (row.usedAt) return this.rejectUsedRefresh(row);

    const now = new Date();
    if (row.familyExpiresAt <= now) {
      await this.revokeFamily(row, 'family_expired');
      throw new InvalidGrantError('refresh_token family expired — authorize again');
    }
    if (row.expiresAt <= now) throw new InvalidGrantError('refresh_token expired');
    if (resource && resource.href !== row.resource) throw new InvalidTargetError('resource does not match the grant');

    const granted = row.scope.split(' ').filter(Boolean);
    const requested = scopes?.length ? scopes : granted;
    if (!requested.every((s) => granted.includes(s))) throw new InvalidScopeError('requested scope exceeds the original grant');

    // D12: 역할은 갱신 때 DB 에서 다시 읽는다 — 관리자에서 내려갔거나 데모 계정이면 가족째 끝
    const user = await this.loadAllowedUser(row.userId);
    if (!user) {
      await this.revokeFamily(row, 'not_admin');
      throw new InvalidGrantError('user is no longer allowed');
    }

    // 회전: "아직 안 쓴 행이면 쓴 것으로" 를 한 문장으로(0단계와 같은 원자적 회전)
    const claimed = await this.refreshTokens.update({ id: row.id, usedAt: IsNull(), revokedAt: IsNull() }, { usedAt: now });
    if (claimed.affected !== 1) return this.rejectUsedRefresh({ ...row, usedAt: now });

    const tokens = await this.issueTokens(user, row.clientId, requested, row.resource, row.familyId, row.familyExpiresAt);
    await this.log(AuditAction.OAUTH_TOKEN_REFRESH, user.id, { clientId: row.clientId, familyId: row.familyId });
    return tokens;
  }

  // ───────────── 리소스 서버 쪽 — access 검증(4단계 MCP 가드가 부른다) ─────────────

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    let decoded: { header: { typ?: string }; payload: McpAccessClaims };
    try {
      decoded = this.jwt.verify(token, {
        secret: this.config.accessSecret,
        algorithms: ['HS256'],
        issuer: this.config.issuer,
        audience: this.config.resource,
        complete: true,
      }) as unknown as typeof decoded;
    } catch {
      throw new InvalidTokenError('Invalid or expired token');
    }
    // typ 확인: 같은 키로 서명된 다른 종류의 JWT 를 access 로 착각하지 않게(RFC 9068 §4)
    if (decoded.header.typ?.toLowerCase() !== 'at+jwt') throw new InvalidTokenError('Invalid token type');

    const claims = decoded.payload;
    if (await this.redis.isBlacklisted(keys.revokedJti(claims.jti))) throw new InvalidTokenError('Token has been revoked');
    // D11: 비밀번호 변경 등으로 세션 일괄 폐기된 이전 발급분 거절 — 웹 verifyAccessToken 과 같은 기준
    const revokedAt = await this.redis.getSessionsRevokedAt(Number(claims.sub));
    if (revokedAt !== null && claims.iat < revokedAt) throw new InvalidTokenError('Session revoked');

    return {
      token,
      clientId: claims.client_id,
      scopes: claims.scope.split(' ').filter(Boolean),
      expiresAt: claims.exp,
      resource: new URL(claims.aud),
      extra: { userId: Number(claims.sub), roles: claims.roles, jti: claims.jti },
    };
  }

  // ───────────── /revoke (RFC 7009) ─────────────

  /** 남의 토큰이거나 모르는 토큰이면 조용히 무시한다(RFC 7009 — 응답은 항상 200, SDK 가 낸다) */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    if (request.token_type_hint !== 'access_token') {
      const row = await this.refreshTokens.findOne({ where: { tokenHash: sha256(request.token) } });
      if (row) {
        if (row.clientId === client.client_id) await this.revokeFamily(row, 'revoked');
        return;
      }
    }
    try {
      const info = await this.verifyAccessToken(request.token);
      if (info.clientId !== client.client_id) return;
      const ttl = (info.expiresAt ?? 0) - Math.floor(Date.now() / 1000);
      if (ttl > 0) await this.redis.addToBlacklist(keys.revokedJti(String(info.extra?.jti)), ttl);
      await this.log(AuditAction.OAUTH_TOKEN_REVOKED, Number(info.extra?.userId), { clientId: client.client_id, kind: 'access' });
    } catch {
      // 이미 만료됐거나 우리 토큰이 아님 — 할 일 없음
    }
  }

  /** MCP 가드가 매 요청 역할·데모 여부를 다시 읽는다 — access(15분) 안에서도 관리자에서 내려가면 즉시 막히게 */
  findUserWithRoles(userId: number): Promise<UserModel | null> {
    return this.users.findOne({ where: { id: userId }, relations: ['roles'] });
  }

  /** D11 — 비밀번호 변경 등 "자격 증명이 바뀐" 뒤: 이 사용자의 MCP refresh 전부 폐기(access 는 sessions-revoked-at 으로) */
  async revokeAllForUser(userId: number): Promise<void> {
    await this.refreshTokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: 'sessions_revoked' });
  }

  // ───────────── 내부 ─────────────

  private toPending(client: OAuthClientInformationFull, params: AuthorizationParams): PendingAuthorization {
    const scopes = params.scopes?.length ? params.scopes : [McpOAuthConfig.SCOPE];
    if (!scopes.every((s) => s === McpOAuthConfig.SCOPE)) throw new InvalidScopeError(`only "${McpOAuthConfig.SCOPE}" is supported`);
    const resource = params.resource?.href ?? this.config.resource; // 스펙상 MUST 지만 안 보낸 클라이언트는 우리 MCP 로 본다
    if (resource !== this.config.resource) throw new InvalidTargetError('unknown resource');
    return {
      clientId: client.client_id,
      clientName: client.client_name ?? null,
      verifiedHost: client.client_id.startsWith('https://') ? new URL(client.client_id).host : null,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      ...(params.state !== undefined ? { state: params.state } : {}),
      scopes,
      resource,
      createdAt: Date.now(),
    };
  }

  private async issueTokens(user: UserModel, clientId: string, scopes: string[], resource: string, familyId: string, familyExpiresAt: Date): Promise<OAuthTokens> {
    const roles = user.roles?.map((r) => r.name) ?? [];
    const accessToken = this.jwt.sign(
      { client_id: clientId, scope: scopes.join(' '), roles, jti: randomUUID() },
      {
        secret: this.config.accessSecret,
        algorithm: 'HS256',
        expiresIn: McpOAuthConfig.ACCESS_TTL_SECONDS,
        issuer: this.config.issuer,
        audience: resource,
        subject: String(user.id),
        header: { alg: 'HS256', typ: 'at+jwt' },
      },
    );

    const refreshToken = randomToken();
    const expiresAt = new Date(Math.min(Date.now() + McpOAuthConfig.REFRESH_TTL_SECONDS * 1000, familyExpiresAt.getTime()));
    await this.refreshTokens.insert({ tokenHash: sha256(refreshToken), familyId, clientId, userId: user.id, scope: scopes.join(' '), resource, expiresAt, familyExpiresAt });

    return { access_token: accessToken, token_type: 'Bearer', expires_in: McpOAuthConfig.ACCESS_TTL_SECONDS, refresh_token: refreshToken, scope: scopes.join(' ') };
  }

  /** 이미 회전된 refresh 가 다시 왔다 — 유예 안이면 거절만, 밖이면 재사용 감지로 가족 폐기(0단계와 같은 판단) */
  private async rejectUsedRefresh(row: OAuthRefreshTokenEntity): Promise<never> {
    const sinceUseMs = Date.now() - new Date(row.usedAt as Date).getTime();
    if (sinceUseMs < McpOAuthConfig.REUSE_GRACE_MS) {
      await this.log(AuditAction.OAUTH_TOKEN_REFRESH, row.userId, { clientId: row.clientId, familyId: row.familyId, reason: 'reuse_within_grace', sinceUseMs }, false);
      throw new InvalidGrantError('refresh_token already used');
    }
    await this.revokeFamily(row, 'reuse', { sinceUseMs });
    throw new InvalidGrantError('refresh_token already used');
  }

  private async revokeFamilyOfUsedCode(code: string, presentedBy: string): Promise<void> {
    const used = await this.redis.getCache<{ familyId: string }>(keys.usedCode(code));
    if (!used) return; // 처음 보는 코드이거나 만료 — 재사용 신호가 아니다
    const row = await this.refreshTokens.findOne({ where: { familyId: used.familyId }, order: { createdAt: 'ASC' } });
    if (row) await this.revokeFamily(row, 'code_reuse', { presentedBy });
  }

  private async revokeFamily(row: Pick<OAuthRefreshTokenEntity, 'familyId' | 'userId' | 'clientId'>, reason: OAuthRevokeReason, extra: Record<string, unknown> = {}): Promise<void> {
    const result = await this.refreshTokens.update({ familyId: row.familyId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: reason });
    const action = reason === 'revoked' ? AuditAction.OAUTH_TOKEN_REVOKED : AuditAction.OAUTH_TOKEN_REFRESH;
    await this.log(action, row.userId, { clientId: row.clientId, familyId: row.familyId, reason, revokedRows: result.affected ?? 0, ...extra }, reason === 'revoked');
  }

  /** MCP 를 쓸 수 있는 사용자 = 관리자 ∧ 데모 아님(D9·D12). 아니면 null */
  private async loadAllowedUser(userId: number): Promise<UserModel | null> {
    const user = await this.users.findOne({ where: { id: userId }, relations: ['roles'] });
    if (!user || user.isDemo || !user.roles?.some((r) => r.name === Role.ADMIN)) return null;
    return user;
  }

  private log(action: AuditAction, userId: number | undefined, metadata: Record<string, unknown>, success = true): Promise<void> {
    return this.audit.log({ ...currentOAuthRequestContext(), userId, action, metadata, success });
  }
}
