'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { isAxiosError } from 'axios';
import type { OAuthConsentRequest } from '@shopping-mall/shared';
import { useRequireAuth } from '@/hooks/useRequireAuth';
import { useConsentDecision, useConsentRequest } from '@/hooks/useOAuthConsent';
import { isLoopbackRedirectUrl, navigateToClient } from '@/lib/oauth/loopback-redirect';

const card = 'max-w-[460px] w-full flex flex-col gap-5 p-8 rounded-xl border border-gray-200 bg-white shadow-[0_12px_30px_rgba(15,23,42,0.15)]';
const primaryBtn = 'flex-1 px-3 py-2.5 rounded-[10px] bg-primary-600 text-white text-sm font-semibold cursor-pointer hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed';
const secondaryBtn = 'flex-1 px-3 py-2.5 rounded-[10px] border border-gray-300 text-sm font-medium text-gray-700 bg-white cursor-pointer hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed';

const BLOCKED_MESSAGE: Record<NonNullable<OAuthConsentRequest['blockedReason']>, string> = {
  not_admin: '관리자 계정만 MCP 클라이언트 연결을 허용할 수 있습니다.',
  demo: '체험(데모) 계정으로는 MCP 클라이언트를 연결할 수 없습니다.',
};

function Spinner({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[400px]" role="status" aria-live="polite">
      <div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[400px]">
      <div className={card}>
        <h1 className="text-xl font-bold">{title}</h1>
        <div className="text-sm text-gray-600 leading-relaxed">{children}</div>
      </div>
    </div>
  );
}

/**
 * MCP OAuth 동의 화면(docs/roadmap/ex-mcp-oauth.md 3단계, D3·D4·D9).
 *
 * 흐름: Claude Code 등 → 백엔드 `/authorize` → 여기(`?request=<id>`) → 허용/거절 → 루프백 주소로 이동(code 또는 access_denied).
 * - 로그인 안 돼 있으면 useRequireAuth 가 쿼리까지 실어 `/login?redirect=` 로 보낸다(로그인 뒤 다시 이 화면).
 * - 앱 이름은 **자칭**이다. CIMD 로 확인된 출처(verifiedHost)만 "확인됨"으로 보여 주고, 아니면 경고와 함께 이름을 인용부호로만 보여 준다.
 * - 결정은 fetch(authClient) → `{ redirectUrl }` → 루프백인지 확인 → `location.assign`. 폼 POST 로 하지 않는 이유: CSP `form-action 'self'`
 *   가 폼 제출의 리다이렉트(→ localhost)를 막는다(D4).
 */
export default function ConsentContent() {
  const requestId = useSearchParams().get('request');
  const { user, isLoggedIn, isChecking } = useRequireAuth();
  const query = useConsentRequest(requestId, isLoggedIn);
  const decision = useConsentDecision(requestId ?? '');
  const [leaving, setLeaving] = useState<'approved' | 'denied' | null>(null);
  const [unsafeRedirect, setUnsafeRedirect] = useState(false);

  if (!requestId) {
    return <Notice title="잘못된 연결 요청">주소에 요청 정보가 없습니다. 연결을 시작한 프로그램에서 다시 시도해 주세요.</Notice>;
  }
  if (isChecking || !isLoggedIn) return <Spinner label="로그인 상태를 확인하는 중" />;
  if (query.isPending) return <Spinner label="연결 요청을 불러오는 중" />;

  if (query.isError) {
    const expired = isAxiosError(query.error) && query.error.response?.status === 404;
    return expired ? (
      <Notice title="만료되었거나 이미 처리된 요청">
        이 연결 요청은 10분이 지나 만료됐거나 이미 허용·거절되었습니다. 연결을 시작한 프로그램(예: Claude Code)에서 다시 시도해 주세요.
      </Notice>
    ) : (
      <Notice title="요청을 불러오지 못했습니다">잠시 후 이 페이지를 새로고침해 주세요.</Notice>
    );
  }

  if (leaving) {
    return (
      <Notice title={leaving === 'approved' ? '연결을 허용했습니다' : '연결을 거절했습니다'}>
        프로그램으로 결과를 전달했습니다. 이 창은 닫아도 됩니다.
      </Notice>
    );
  }

  const request = query.data;
  const decide = async (approve: boolean) => {
    const { redirectUrl } = await decision.mutateAsync(approve);
    if (!isLoopbackRedirectUrl(redirectUrl)) {
      setUnsafeRedirect(true); // 서버가 보장하지만 이동 직전에 한 번 더 — 바깥 주소면 코드를 넘기지 않는다
      return;
    }
    setLeaving(approve ? 'approved' : 'denied');
    navigateToClient(redirectUrl);
  };

  const decisionError = (() => {
    if (unsafeRedirect) return '안전하지 않은 이동 주소라 중단했습니다. 관리자에게 알려 주세요.';
    if (!decision.isError) return null;
    const status = isAxiosError(decision.error) ? decision.error.response?.status : undefined;
    if (status === 404) return '이 요청은 만료됐거나 이미 처리되었습니다. 프로그램에서 다시 시작해 주세요.';
    if (status === 403) return '이 계정으로는 연결을 허용할 수 없습니다.';
    return '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  })();

  const appName = request.client.claimedName?.trim() || '이름을 밝히지 않은 앱';
  const expiresAt = new Date(request.expiresAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="flex flex-col items-center justify-center min-h-[400px] pt-6">
      <section className={card} aria-labelledby="consent-title">
        <h1 id="consent-title" className="text-xl font-bold">MCP 클라이언트 연결 요청</h1>

        <div className="flex flex-col gap-1">
          {request.client.verifiedHost ? (
            <>
              <p className="text-base font-semibold text-gray-900">{appName}</p>
              <p className="text-sm text-green-700">
                <span aria-hidden="true">✔ </span>
                <span className="font-medium">{request.client.verifiedHost}</span> 에서 확인된 앱입니다.
              </p>
            </>
          ) : (
            <>
              <p className="text-base font-semibold text-gray-900">확인되지 않은 앱</p>
              <p className="text-sm text-amber-700">
                스스로 밝힌 이름: “{appName}” — 이름은 누구나 지어 붙일 수 있습니다. <strong>직접 시작한 연결이 아니면 거절하세요.</strong>
              </p>
            </>
          )}
        </div>

        <dl className="flex flex-col gap-3 text-sm">
          <div>
            <dt className="font-medium text-gray-700">요청한 권한</dt>
            {request.scopes.map((scope) => (
              <dd key={scope.name} className="text-gray-600 mt-0.5">{scope.description}</dd>
            ))}
          </div>
          <div>
            <dt className="font-medium text-gray-700">연결될 곳</dt>
            <dd className="text-gray-600 mt-0.5">
              이 컴퓨터의 프로그램(<span className="font-mono">{request.redirectHost}</span>) — 허용하면 일회용 코드가 이 컴퓨터 밖으로 나가지 않습니다.
            </dd>
          </div>
          <div>
            <dt className="font-medium text-gray-700">사용할 계정</dt>
            <dd className="text-gray-600 mt-0.5">{user?.email}</dd>
          </div>
        </dl>

        {!request.canApprove && request.blockedReason && (
          <p role="alert" className="text-sm text-red-600">{BLOCKED_MESSAGE[request.blockedReason]}</p>
        )}
        {decisionError && <p role="alert" className="text-sm text-red-600">{decisionError}</p>}

        <div className="flex gap-2">
          <button type="button" className={secondaryBtn} disabled={decision.isPending} onClick={() => decide(false).catch(() => undefined)}>
            거절
          </button>
          {request.canApprove && (
            <button type="button" className={primaryBtn} disabled={decision.isPending} aria-busy={decision.isPending} onClick={() => decide(true).catch(() => undefined)}>
              {decision.isPending ? '처리 중…' : '허용'}
            </button>
          )}
        </div>
        <p className="text-xs text-gray-500">이 요청은 {expiresAt}에 만료됩니다.</p>
      </section>
    </div>
  );
}
