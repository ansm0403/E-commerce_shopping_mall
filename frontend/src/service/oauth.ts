import type { OAuthConsentDecisionResponse, OAuthConsentRequest } from '@shopping-mall/shared';
import { authClient } from '../lib/axios/axios-http-client';

/**
 * MCP OAuth 동의 API(백엔드 `oauth/oauth-consent.controller.ts`).
 * authClient(Bearer)로 부른다 — 쿠키 인증이 아니라서 다른 사이트가 이 사용자의 브라우저로 "허용"을 보내는 CSRF 가 성립하지 않는다(D4).
 */
export function getConsentRequest(requestId: string) {
  return authClient.get<OAuthConsentRequest>(`/oauth/requests/${encodeURIComponent(requestId)}`);
}

export function decideConsent(requestId: string, approve: boolean) {
  return authClient.post<OAuthConsentDecisionResponse>(`/oauth/requests/${encodeURIComponent(requestId)}/decision`, { approve });
}
