/** 웹 세션 일괄 폐기(비밀번호 변경 · 웹 refresh 재사용 감지) — OAuth 모듈이 듣고 MCP refresh 도 폐기한다(D11) */
export const SESSIONS_REVOKED_EVENT = 'auth.sessions.revoked';
export interface SessionsRevokedEvent {
  userId: number;
}
