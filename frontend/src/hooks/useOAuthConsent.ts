'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { decideConsent } from '@/service/oauth';
import { consentRequestQueryOptions } from '@/lib/react-query/oauth-query-options';

/** 동의 대기 요청 조회 — 로그인이 확인된 뒤에만(enabled) */
export function useConsentRequest(requestId: string | null, enabled: boolean) {
  return useQuery({ ...consentRequestQueryOptions(requestId ?? ''), enabled: enabled && !!requestId });
}

/** 허용·거절 → 이동할 루프백 주소. 이동 자체는 화면이 한다(루프백 확인 뒤 location.assign) */
export function useConsentDecision(requestId: string) {
  return useMutation({
    mutationFn: (approve: boolean) => decideConsent(requestId, approve).then((res) => res.data),
  });
}
