import { queryOptions } from '@tanstack/react-query';
import { getConsentRequest } from '../../service/oauth';

export const oauthKeys = {
  all: ['oauth'] as const,
  consent: (requestId: string) => [...oauthKeys.all, 'consent', requestId] as const,
};

/**
 * 동의 대기 요청 — 일회용이라 캐시하지 않고(gcTime 0) 다시 시도하지 않는다(404 = 만료·이미 처리, 재시도해도 같다).
 * 창 포커스 때 다시 받지 않는다: 결정 뒤 같은 키로 다시 받으면 404 가 "만료"로 보여 성공 화면을 덮는다.
 */
export const consentRequestQueryOptions = (requestId: string) =>
  queryOptions({
    queryKey: oauthKeys.consent(requestId),
    queryFn: () => getConsentRequest(requestId).then((res) => res.data),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
