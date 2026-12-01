/**
 * MCP OAuth 동의 화면 ↔ 백엔드 동의 API 와이어 타입(docs/roadmap/ex-mcp-oauth.md 3단계).
 * 백엔드는 `import type` 으로만 쓴다(CLAUDE.md §9 — shared 값 import 금지).
 */

/** 허용할 수 없는 이유 — 화면은 "거절"만 보여 준다 */
export type OAuthConsentBlockedReason = 'not_admin' | 'demo';

export interface OAuthConsentScope {
  name: string;
  description: string;
}

/** GET /oauth/requests/:id — 동의 화면이 그릴 내용 */
export interface OAuthConsentRequest {
  client: {
    /** 클라이언트가 **스스로 밝힌** 이름(DCR). 신원이 아니다 — 화면은 "확인되지 않음"으로 표시한다 */
    claimedName: string | null;
    /** CIMD 로 확인된 출처(예: claude.ai). 있으면 그 도메인이 클라이언트 문서를 내줬다는 것까지는 확인된다 */
    verifiedHost: string | null;
  };
  /** 인가 코드가 갈 곳 — 항상 이 PC 의 루프백(예: localhost:43912) */
  redirectHost: string;
  scopes: OAuthConsentScope[];
  /** 대기 요청 만료 시각(ISO) */
  expiresAt: string;
  canApprove: boolean;
  blockedReason: OAuthConsentBlockedReason | null;
}

/** POST /oauth/requests/:id/decision */
export interface OAuthConsentDecisionRequest {
  approve: boolean;
}

export interface OAuthConsentDecisionResponse {
  /** 브라우저가 이동할 주소 — 루프백 redirect_uri 에 code(허용) 또는 error=access_denied(거절) */
  redirectUrl: string;
}
