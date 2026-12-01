import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

// 엔티티 순환 import 가 @swc/jest 에서 TDZ 로 죽는 것을 피한다 — 가드는 provider·AuthService 를 주입받기만 한다
jest.mock('../auth/auth.service', () => ({ AuthService: class {} }));
jest.mock('./mcp-oauth.provider', () => ({ McpOAuthProvider: class {} }));

import { McpAuthGuard } from './mcp-auth.guard';
import type { McpOAuthConfig } from './oauth.config';

const RESOURCE = 'https://api.example.test/v1/admin/mcp';
const contextOf = (authorization?: string) => {
  const req: Record<string, unknown> = { headers: authorization ? { authorization } : {} };
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => (headers[k] = v) };
  const ctx = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
  return { ctx, req, headers };
};

describe('McpAuthGuard (D10)', () => {
  const authService = { verifyAccessToken: jest.fn() };
  const provider = { verifyAccessToken: jest.fn(), findUserWithRoles: jest.fn() };
  const config = { enabled: true, resource: RESOURCE } as unknown as McpOAuthConfig;
  const guard = () => new McpAuthGuard(authService as never, config, provider as never);

  beforeEach(() => {
    jest.resetAllMocks();
    (config as { enabled: boolean }).enabled = true;
    provider.verifyAccessToken.mockResolvedValue({ token: 't', clientId: 'client-1', scopes: ['mcp:read'], extra: { userId: 7, roles: ['admin'] } });
    provider.findUserWithRoles.mockResolvedValue({ id: 7, email: 'a@test.local', isDemo: false, roles: [{ name: 'admin' }] });
  });

  it('플래그 꺼짐 → 웹 JwtAuthGuard 그대로(headersHelper 방식, 롤백 경로)', async () => {
    (config as { enabled: boolean }).enabled = false;
    authService.verifyAccessToken.mockResolvedValue({ sub: 1, roles: ['admin'] });
    const { ctx, req } = contextOf('Bearer web-token');
    await expect(guard().canActivate(ctx)).resolves.toBe(true);
    expect(authService.verifyAccessToken).toHaveBeenCalledWith('web-token');
    expect(provider.verifyAccessToken).not.toHaveBeenCalled();
    expect(req.user).toEqual({ sub: 1, roles: ['admin'] });
  });

  it('토큰 없음 → 401 + WWW-Authenticate(resource_metadata = 경로 붙은 보호 리소스 메타데이터)', async () => {
    const { ctx, headers } = contextOf();
    await expect(guard().canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(headers['WWW-Authenticate']).toBe(
      'Bearer error="invalid_token", error_description="Missing Authorization header", scope="mcp:read", resource_metadata="https://api.example.test/.well-known/oauth-protected-resource/v1/admin/mcp"',
    );
  });

  it('검증 실패(웹 토큰·만료·aud 불일치 등) → 401 invalid_token', async () => {
    provider.verifyAccessToken.mockRejectedValue(new InvalidTokenError('Invalid or expired token'));
    const { ctx, headers } = contextOf('Bearer web-admin-token');
    await expect(guard().canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(headers['WWW-Authenticate']).toContain('error="invalid_token"');
  });

  it('scope 에 mcp:read 가 없으면 403 insufficient_scope', async () => {
    provider.verifyAccessToken.mockResolvedValue({ token: 't', clientId: 'c', scopes: [], extra: { userId: 7 } });
    const { ctx, headers } = contextOf('Bearer t');
    await expect(guard().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    expect(headers['WWW-Authenticate']).toContain('error="insufficient_scope"');
  });

  it('사용자가 없으면 401', async () => {
    provider.findUserWithRoles.mockResolvedValue(null);
    await expect(guard().canActivate(contextOf('Bearer t').ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('통과 → req.user 는 **지금 DB 의 역할**(토큰에 실린 역할이 아니라) — 뒤의 RolesGuard·DemoAccountGuard 가 판정', async () => {
    provider.findUserWithRoles.mockResolvedValue({ id: 7, email: 'a@test.local', isDemo: true, roles: [{ name: 'buyer' }] });
    const { ctx, req } = contextOf('Bearer t');
    await expect(guard().canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toEqual({ sub: 7, email: 'a@test.local', roles: ['buyer'], isDemo: true, type: 'access', oauthClientId: 'client-1' });
  });

  it('Bearer 대소문자 무시, 다른 방식(Basic)은 401', async () => {
    await expect(guard().canActivate(contextOf('bearer t').ctx)).resolves.toBe(true);
    await expect(guard().canActivate(contextOf('Basic abc').ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
