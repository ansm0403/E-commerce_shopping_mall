import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { McpOAuthConfig } from './oauth.config';
import { McpOAuthProvider } from './mcp-oauth.provider';

/**
 * MCP 라우트의 인증(D10) — `MCP_OAUTH_ENABLED` 로 두 방식 중 하나만 받는다.
 *
 * - 꺼짐: JwtAuthGuard 그대로(웹 관리자 토큰 = Claude Code headersHelper 방식). 롤백은 플래그 하나.
 * - 켜짐: **MCP OAuth access token 만**. 웹 토큰은 키가 달라 서명에서 떨어진다(D5).
 *   검증 순서: 서명(MCP 전용 키) → typ=at+jwt → iss → **aud=이 MCP 주소** → 만료 → jti 블랙리스트 → 세션 일괄 폐기 기준 시각
 *   (여기까지 provider.verifyAccessToken) → scope `mcp:read` → **사용자를 DB 에서 다시 읽어** req.user 를 채운다.
 *   역할·데모 판정은 뒤의 RolesGuard·DemoAccountGuard 가 웹과 같은 규칙으로 한다 — 토큰에 실린 역할이 아니라 지금의 역할.
 * - 실패 응답은 SDK requireBearerAuth 와 같은 형식: 401(invalid_token)·403(insufficient_scope) + `WWW-Authenticate: Bearer error=…,
 *   error_description=…, scope="mcp:read", resource_metadata="…"`. 클라이언트(Claude Code)는 이 주소로 OAuth 탐색을 시작한다(1단계 실측).
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly webGuard: JwtAuthGuard;

  constructor(
    authService: AuthService,
    private readonly config: McpOAuthConfig,
    private readonly provider: McpOAuthProvider,
  ) {
    this.webGuard = new JwtAuthGuard(authService);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled) return this.webGuard.canActivate(context);

    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: unknown }>();
    const res = http.getResponse<Response>();
    const challenge = (error: string, description: string) =>
      res.setHeader(
        'WWW-Authenticate',
        `Bearer error="${error}", error_description="${description}", scope="${McpOAuthConfig.SCOPE}", resource_metadata="${getOAuthProtectedResourceMetadataUrl(new URL(this.config.resource))}"`,
      );
    const unauthorized = (description: string) => {
      challenge('invalid_token', description);
      return new UnauthorizedException({ error: 'invalid_token', error_description: description });
    };

    const header = req.headers.authorization ?? '';
    const [type, token] = header.split(' ');
    if (type?.toLowerCase() !== 'bearer' || !token) throw unauthorized('Missing Authorization header');

    let info;
    try {
      info = await this.provider.verifyAccessToken(token);
    } catch (error) {
      throw unauthorized((error as Error).message || 'Invalid token');
    }
    if (!info.scopes.includes(McpOAuthConfig.SCOPE)) {
      challenge('insufficient_scope', 'Insufficient scope');
      throw new ForbiddenException({ error: 'insufficient_scope', error_description: 'Insufficient scope' });
    }

    const userId = Number(info.extra?.userId);
    const user = await this.provider.findUserWithRoles(userId);
    if (!user) throw unauthorized('User not found');

    // 웹 토큰 payload 와 같은 모양 — RolesGuard(roles)·DemoAccountGuard(isDemo)·@User('sub') 가 그대로 돈다
    req.user = {
      sub: user.id,
      email: user.email,
      roles: user.roles?.map((r) => r.name) ?? [],
      isDemo: user.isDemo ?? false,
      type: 'access',
      oauthClientId: info.clientId,
    };
    return true;
  }
}
