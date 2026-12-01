import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { McpOAuthProvider } from '../mcp-oauth.provider';
import { SESSIONS_REVOKED_EVENT } from '../oauth.events';
import type { SessionsRevokedEvent } from '../oauth.events';

/**
 * D11 — 웹에서 세션 일괄 폐기(비밀번호 변경 · refresh 재사용 감지)가 일어나면 MCP OAuth refresh 도 전부 폐기한다.
 * AuthService 가 OAuth 모듈을 직접 알면 순환 의존이 생겨 이벤트로 잇는다. 발신 쪽은 emitAsync 를 await 한다 —
 * "비밀번호를 바꿨으면 응답이 가기 전에 Claude Code 도 끊겨 있어야" 하므로 비동기로 흘려보내지 않는다.
 */
@Injectable()
export class SessionsRevokedListener {
  constructor(private readonly provider: McpOAuthProvider) {}

  @OnEvent(SESSIONS_REVOKED_EVENT)
  async handle(event: SessionsRevokedEvent): Promise<void> {
    await this.provider.revokeAllForUser(event.userId);
  }
}
