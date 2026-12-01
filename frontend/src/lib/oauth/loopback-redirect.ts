const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * 동의 뒤 이동할 주소가 **이 PC 의 루프백**인지 — 서버가 이미 보장하지만(D6) 이동 직전에 한 번 더 본다(심층 방어).
 * 서버 응답이 어떤 이유로든 바깥 주소를 담고 오면 `location.assign` 하지 않는다 — 코드가 남의 서버로 가는 유일한 길을 막는다.
 * 백엔드 `oauth-clients.store.ts isLoopbackRedirect` 와 같은 규칙(http · 루프백 호스트 · fragment 없음).
 */
/** 동의 결과를 들고 프로그램(루프백)으로 이동 — 테스트에서 바꿔 끼울 수 있게 분리(jsdom 은 location.assign 을 못 한다) */
export function navigateToClient(url: string): void {
  window.location.assign(url);
}

export function isLoopbackRedirectUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname) && !u.hash;
  } catch {
    return false;
  }
}
