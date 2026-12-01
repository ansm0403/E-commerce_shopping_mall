/**
 * 로그인 뒤 돌아갈 경로(`/login?redirect=…`) — 같은 사이트 안의 경로만 받는다(열린 리다이렉트 방지).
 *
 * 브라우저는 URL 을 해석하기 전에 **탭·개행(\t \n \r)을 지운다**(WHATWG URL). 그래서 `/\t/evil.example` 은 검사할 때는
 * `/` 하나로 시작하지만 이동할 때는 `//evil.example`(프로토콜 상대 주소 = 남의 사이트)이 된다. 역슬래시도 브라우저가 `/` 로 바꾼다.
 * → 제어 문자나 역슬래시가 **어디에든** 있으면 버린다(docs/roadmap/ex-security-api-boundary.md §8 "로그인 후 이동 경로의 탭·개행").
 * MCP 동의 화면이 `/login?redirect=/oauth/consent?request=…` 로 이 경로를 쓴다 — 쿼리는 그대로 살린다.
 */
export function safeRedirectPath(raw: string | null): string {
  if (!raw) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F\\]/.test(raw)) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  return raw;
}
