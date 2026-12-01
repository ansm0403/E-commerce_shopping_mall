import { isCrossSiteRequest } from './same-origin';

const headersOf = (h: Record<string, string>) => ({ get: (name: string) => h[name.toLowerCase()] ?? null });

describe('isCrossSiteRequest — BFF 로그인 CSRF 방지', () => {
  it.each([
    ['같은 사이트 fetch(운영)', { 'sec-fetch-site': 'same-origin', origin: 'https://shop.ansmoon.dev', host: 'shop.ansmoon.dev' }, false],
    ['옛 Vercel 주소도 자기 자신에게는 같은 사이트', { 'sec-fetch-site': 'same-origin', origin: 'https://shopping-mall-frontend-dusky.vercel.app', host: 'shopping-mall-frontend-dusky.vercel.app' }, false],
    ['로컬 운영 빌드 3100', { origin: 'http://localhost:3100', host: 'localhost:3100' }, false],
    ['브라우저 밖 호출(헤더 없음)', { host: 'shop.ansmoon.dev' }, false],
    ['다른 사이트의 숨은 요청', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example', host: 'shop.ansmoon.dev' }, true],
    ['같은 상위 도메인의 다른 서브도메인', { 'sec-fetch-site': 'same-site', origin: 'https://api.ansmoon.dev', host: 'shop.ansmoon.dev' }, true],
    ['Sec-Fetch-Site 없는 옛 브라우저 + 다른 Origin', { origin: 'https://evil.example', host: 'shop.ansmoon.dev' }, true],
    ['Origin: null(샌드박스 iframe)', { origin: 'null', host: 'shop.ansmoon.dev' }, true],
    ['프록시가 Host 를 바꿔도 Sec-Fetch-Site 가 same-origin 이면 통과(운영 정상 로그인 보호)', { 'sec-fetch-site': 'same-origin', origin: 'https://shop.ansmoon.dev', host: 'internal.vercel' }, false],
    ['옛 브라우저: x-forwarded-host 가 원래 호스트', { origin: 'https://shop.ansmoon.dev', 'x-forwarded-host': 'shop.ansmoon.dev', host: 'internal.vercel' }, false],
  ])('%s → %s', (_label, h, expected) => {
    expect(isCrossSiteRequest(headersOf(h))).toBe(expected);
  });
});
