import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Ip, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { runWithOAuthRequestContext } from './oauth-request-context';
import type { OAuthConsentBlockedReason, OAuthConsentDecisionResponse, OAuthConsentRequest } from '@shopping-mall/shared';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { User } from '../auth/decorators/user.decorator';
import { Role } from '../user/entity/role.entity';
import { McpOAuthProvider } from './mcp-oauth.provider';
import { McpOAuthConfig } from './oauth.config';
import { OAuthDecisionDto } from './dto/oauth-decision.dto';

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  'mcp:read': '관리자 조회 도구 6개(매출 요약 · 주문 통계 · 감사 로그 · 상품 정보 · 리뷰 요약 · 문의 요약)를 읽기 전용으로 사용합니다. 승인·정산 같은 변경은 할 수 없습니다.',
};

/** 요청 id 는 32바이트 base64url(43자) — 그 밖은 조회하지 않고 바로 404 */
const REQUEST_ID = /^[A-Za-z0-9_-]{43}$/;

/**
 * MCP OAuth 동의 API(docs/roadmap/ex-mcp-oauth.md D9) — 프론트 `/oauth/consent` 가 부른다.
 *
 * - **Bearer 인증**(authClient). 쿠키가 아니라 다른 사이트가 사용자 브라우저로 "허용"을 보내는 CSRF 가 성립하지 않는다(D4).
 * - 조회는 로그인만 요구하고 허용 가능 여부를 함께 준다. **허용은 관리자·비데모만**(403), **거절은 로그인한 누구나** —
 *   거절하면 클라이언트가 access_denied 를 받아 기다리기를 멈춘다. 대기 요청은 결정과 함께 지워진다(1회용).
 * - 허용해도 코드는 등록된 **루프백** redirect 로만 간다(D6) — 동의 링크를 남에게 받아 눌러도 코드는 누른 사람의 PC 에 머문다.
 * - 최종 판정은 provider.approveAuthorization 이 DB 에서 역할을 다시 읽어 한 번 더 한다.
 */
@Controller('oauth/requests')
@UseGuards(JwtAuthGuard)
export class OAuthConsentController {
  constructor(private readonly provider: McpOAuthProvider) {}

  @Get(':id')
  async getRequest(@Param('id') id: string, @User('roles') roles: Role[] = [], @User('isDemo') isDemo = false): Promise<OAuthConsentRequest> {
    const pending = REQUEST_ID.test(id) ? await this.provider.getPendingAuthorization(id) : null;
    if (!pending) throw new NotFoundException('만료되었거나 이미 처리된 요청입니다.');
    const blockedReason = this.blockedReason(roles, isDemo);
    return {
      client: { claimedName: pending.clientName, verifiedHost: pending.verifiedHost },
      redirectHost: new URL(pending.redirectUri).host,
      scopes: pending.scopes.map((name) => ({ name, description: SCOPE_DESCRIPTIONS[name] ?? name })),
      expiresAt: new Date(pending.createdAt + McpOAuthConfig.REQUEST_TTL_SECONDS * 1000).toISOString(),
      canApprove: blockedReason === null,
      blockedReason,
    };
  }

  @Post(':id/decision')
  @HttpCode(200)
  async decide(
    @Param('id') id: string,
    @Body() body: OAuthDecisionDto,
    @User('sub') userId: number,
    @User('roles') roles: Role[] = [],
    @User('isDemo') isDemo = false,
    @Ip() ipAddress = 'unknown',
    @Headers('user-agent') userAgent?: string,
  ): Promise<OAuthConsentDecisionResponse> {
    if (!REQUEST_ID.test(id)) throw new NotFoundException('만료되었거나 이미 처리된 요청입니다.');
    if (body.approve && this.blockedReason(roles, isDemo)) throw new ForbiddenException('관리자 계정만 연결을 허용할 수 있습니다.');
    // "누가 어디서 허용했나"가 감사 로그에 남도록 요청 문맥을 실어 부른다 — provider 의 감사 기록은 이 문맥에서 IP·UA 를 읽는다.
    // (SDK 경로는 oauth-router 의 미들웨어가 담지만 이 API 는 Nest 라우트라 그 범위 밖이다 — 실측에서 OAUTH_CODE_ISSUED 의 IP 가 unknown 이었다)
    const redirectUrl = await runWithOAuthRequestContext({ ipAddress, userAgent }, () =>
      body.approve ? this.provider.approveAuthorization(id, userId) : this.provider.denyAuthorization(id),
    );
    if (!redirectUrl) throw new NotFoundException('만료되었거나 이미 처리된 요청입니다.');
    return { redirectUrl };
  }

  private blockedReason(roles: Role[], isDemo: boolean): OAuthConsentBlockedReason | null {
    if (!roles.includes(Role.ADMIN)) return 'not_admin';
    if (isDemo) return 'demo';
    return null;
  }
}
