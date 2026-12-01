/**
 * 로그인 CSRF 방지 — 다른 사이트가 사용자 브라우저로 보낸 BFF 요청을 거절한다(docs/roadmap/ex-security-api-boundary.md §8).
 *
 * 공격: 공격자 사이트가 숨은 요청으로 우리 `/api/auth/login` 에 **공격자 계정**을 넣어 보내면, 피해자 브라우저가 공격자 계정으로 로그인된다.
 * 그 상태로 피해자가 MCP 클라이언트 연결을 "허용"하면 피해자의 Claude Code 가 공격자 계정에 묶인다(입력한 것이 공격자에게 쌓인다).
 *
 * 판정(브라우저가 붙이는 헤더 — 페이지 스크립트가 바꿀 수 없다):
 *  - `Sec-Fetch-Site` 가 있으면 **그것만으로** — `same-origin`(또는 주소창 직접 입력 `none`)만 통과. 최신 브라우저는 항상 붙인다.
 *    Host 비교를 겹쳐 하지 않는 이유: 프록시(Vercel)가 넘기는 Host 가 달라지면 정상 로그인이 403 이 된다 — 확인된 신호 하나로 끝낸다.
 *  - 없으면(옛 브라우저) `Origin` 의 호스트가 요청 호스트(`x-forwarded-host` → `host`)와 같아야
 *  - 둘 다 없으면 브라우저 밖 호출(서버·스크립트)이라 CSRF 대상이 아니다 → 통과
 */
export function isCrossSiteRequest(headers: { get(name: string): string | null }): boolean {
  const site = headers.get('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';

  const origin = headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== (headers.get('x-forwarded-host') ?? headers.get('host'));
  } catch {
    return true; // "null" 등 해석할 수 없는 Origin(샌드박스 iframe·파일) — 같은 사이트일 수 없다
  }
}
