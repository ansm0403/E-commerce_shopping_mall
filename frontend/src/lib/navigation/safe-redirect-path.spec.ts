import { safeRedirectPath } from './safe-redirect-path';
import { isLoopbackRedirectUrl } from '../oauth/loopback-redirect';

describe('safeRedirectPath — 로그인 뒤 이동 경로(열린 리다이렉트 방지)', () => {
  it.each([
    ['/my/orders', '/my/orders'],
    ['/oauth/consent?request=abc_DEF-123', '/oauth/consent?request=abc_DEF-123'], // MCP 동의 화면 — 쿼리 유지
    [null, '/'],
    ['', '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    // 브라우저는 탭·개행을 지운 뒤 해석한다 → 아래는 모두 //evil.example 로 이동했을 것(수정 전 통과)
    ['/\t/evil.example', '/'],
    ['/\n/evil.example', '/'],
    ['/\r\n/evil.example', '/'],
    ['/my\\..\\..\\evil', '/'],
    ['/\u0000/evil.example', '/'],
  ])('%j → %j', (raw, expected) => {
    expect(safeRedirectPath(raw)).toBe(expected);
  });

  it('수정 전 규칙이 통과시키던 것은 실제로 남의 사이트로 간다(브라우저 URL 해석)', () => {
    // 이 테스트는 "왜 고쳤나"의 증거 — WHATWG URL 이 탭을 지워 호스트가 바뀐다
    expect(new URL('/\t/evil.example', 'https://shop.ansmoon.dev').host).toBe('evil.example');
  });
});

describe('isLoopbackRedirectUrl — 동의 뒤 이동 직전 확인', () => {
  it.each([
    ['http://localhost:43912/callback?code=x&state=s', true],
    ['http://127.0.0.1:8080/cb?error=access_denied', true],
    ['http://[::1]:9000/cb', true],
    ['https://localhost/cb', false],
    ['http://localhost.evil.example/cb', false],
    ['https://evil.example/cb?code=x', false],
    ['javascript:alert(1)', false],
    ['http://localhost/cb#code=x', false],
    ['not a url', false],
  ])('%s → %s', (url, expected) => {
    expect(isLoopbackRedirectUrl(url)).toBe(expected);
  });
});
