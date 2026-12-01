# 03. 동의 화면 — "누구에게, 무엇을, 어디로" 를 사람에게 보여 주고 결정을 받기

> MCP OAuth 학습 트랙 3단계(`docs/roadmap/ex-mcp-oauth.md` §5). 2026-12-01.
> 2단계에서 만든 provider 위에 **동의 API 2개 + Next 동의 화면**을 얹고, SDK 라우터를 플래그 뒤에 붙여 브라우저로 끝까지 걸었다.
> MCP 라우트가 OAuth 토큰을 받게 하는 전환은 4단계.

## 1. 한 장 요약

| 만든 것 | 위치 |
|---|---|
| SDK 라우터 mount(플래그 `MCP_OAUTH_ENABLED`, 전역 CORS 앞) | `backend/src/oauth/oauth-router.ts` ← `main.ts` |
| 동의 API: 조회 · 결정 | `GET /v1/oauth/requests/:id` · `POST …/decision {approve}` — `oauth-consent.controller.ts` |
| 동의 화면 | `frontend/src/app/(auth)/oauth/consent/` + `service/oauth.ts` + `hooks/useOAuthConsent.ts` |
| 와이어 타입 | `shared/src/lib/types/oauth/consent.ts` |
| §8 후보 2개 해결 | 로그인 뒤 이동 경로의 탭·개행(`lib/navigation/safe-redirect-path.ts`) · BFF 로그인 CSRF(`app/api/auth/_lib/same-origin.ts`) |

| 확인 | 결과 |
|---|---|
| 브라우저로 끝까지(Playwright, `scripts/mcp-oauth/verify-consent-flow.mjs`) | **16/16** — /authorize → 로그인 → 동의 화면 복귀 → **axe 위반 0** → 허용 → 콜백에 code → 토큰 → 회전 → code 재사용 시 가족 폐기 / 거절 → access_denied |
| 동의 API 경계 e2e(`backend-e2e/src/security/oauth-consent`) | 6건 — CI 에서 플래그 없이 돈다(대기 요청을 Redis 에 직접 심음) |
| 플래그를 켠 서버로 backend-e2e 전체 | 16 스위트 121건 |
| 단위·RTL | 백엔드 oauth 22건 · 프론트 292건(동의 화면 10 · 이동 경로/루프백 · BFF CSRF 포함), eslint 에러 0 |
| **결함 2건(커밋 전 발견·수정)** | §5 — 문자열 `"false"` 가 **허용**으로 처리 · 동의의 감사 로그 IP 가 `unknown` |

## 2. 동의 화면이 막아야 하는 것

| 공격 | 시나리오 | 방어 |
|---|---|---|
| **동의 피싱** | 공격자가 자기 PC 에서 흐름을 시작해 동의 링크를 관리자에게 보낸다 | redirect 가 **루프백뿐**(D6) → code 는 **허용을 누른 사람의 PC** 로 간다. 화면에 "이 컴퓨터의 프로그램(localhost:포트)"을 보여 준다 |
| **가짜 이름** | DCR 로 `client_name: "Claude Code"` 를 등록 | 이름은 **자칭**. CIMD(Claude Code)만 "✔ claude.ai 에서 확인된 앱", 나머지는 "확인되지 않은 앱 — 스스로 밝힌 이름: “…”" + 경고 |
| **클릭재킹** | 동의 화면을 투명 iframe 으로 덮어 클릭 유도 | 프론트 CSP `frame-ancestors 'none'`(이미 있었다) |
| **CSRF** | 다른 사이트가 사용자 브라우저로 "허용"을 보낸다 | 동의 API 는 **Bearer**(authClient) — 쿠키 인증이 아니라 브라우저가 자동으로 실어 주지 않는다(D4) |
| **로그인 CSRF** | 다른 사이트가 피해자를 **공격자 계정**으로 로그인시킨 뒤 피해자가 연결을 허용 → 피해자의 Claude Code 가 공격자 계정에 묶인다 | BFF 로그인이 `Sec-Fetch-Site`(없으면 `Origin`)로 다른 사이트 요청을 403 |
| **열린 리다이렉트** | `/login?redirect=` 조작 / 동의 뒤 이동 주소 조작 | 이동 경로의 탭·개행·역슬래시 거부(§4) · 동의 뒤 `location.assign` 직전에 루프백인지 한 번 더 |

### 왜 폼 POST 가 아니라 fetch → `location.assign` 인가(D4)
정석은 "허용" 폼을 서버에 POST → 302 로 콜백. 그런데 프론트 CSP 의 `form-action 'self'` 는 **폼 제출 뒤 따라가는 리다이렉트**까지 검사해서 `http://localhost:포트` 로 가는 302 를 막는다.
그래서 결정은 fetch 로 보내고 `{ redirectUrl }` 을 받아 스크립트가 이동한다 — 이동은 CSP 의 `form-action` 대상이 아니다.

## 3. 설계에서 계획을 다듬은 곳

1. **D9: 조회는 로그인만, 허용은 관리자·비데모만, 거절은 누구나.** 계획의 화면 상태에 "관리자 아님/데모 → 거절만"이 있었다. 거절하면 클라이언트가 `access_denied` 를 받아 기다리기를 멈춘다. 허용 불가 계정의 허용 시도는 403 이고 **대기 요청을 건드리지 않는다**(남이 지워 버리지 못하게).
2. **SDK 라우터 mount 를 3단계로 당겼다**(플래그 뒤). `/authorize` 가 열려야 동의 화면까지 실제로 흐른다. MCP 가드 전환만 4단계.
3. 요청 id 는 32바이트 base64url(43자)만 받는다 — 그 밖은 Redis 를 묻지도 않고 404.

## 4. 로그인 뒤 이동 경로의 탭·개행(§8 후보 해결)

```
수정 전 검사: "/" 로 시작하고 "//" 나 "/\" 로 시작하지 않으면 통과
입력:        /\t/evil.example          ← 검사 통과("/\t" 로 시작)
브라우저:    URL 해석 전에 탭·개행을 지운다(WHATWG URL) → //evil.example → 남의 사이트
```
테스트가 그 증거를 직접 보여 준다: `new URL('/\t/evil.example', 'https://shop.ansmoon.dev').host === 'evil.example'`.
→ 제어 문자(U+0000~001F, 007F)나 역슬래시가 **어디에든** 있으면 버린다. 동의 화면이 `/login?redirect=/oauth/consent?request=…` 로 이 경로를 쓰게 되면서 같이 고쳤다.

## 5. 커밋 전에 잡은 결함 2건

### 5-1. 문자열 `"false"` 가 **허용**으로 처리됐다
e2e 에 "approve 가 boolean 이 아니면 400" 을 넣었더니 `{ approve: 'yes' }` 가 200 이었다. 더 찔러 보니:
```
POST /v1/oauth/requests/<id>/decision  { "approve": "false" }  →  200, redirectUrl 에 code
```
**거절하려던 요청에 인가 코드가 나갔다.** 원인은 전역 ValidationPipe 의 `enableImplicitConversion` — DTO 타입이 boolean 이면 값을 `Boolean(값)` 으로 바꾸는데, `Boolean("false") === true` 다.
우리 화면은 진짜 boolean 을 보내니 당장 뚫리진 않지만, 다른 클라이언트·수동 호출에서 "거절 → 허용"으로 뒤집히는 방향이라 동의 API 에선 치명적인 종류.
→ DTO 에 `@Transform(({ obj, key }) => obj[key])` — 변환 전 **원래 값**을 돌려줘 `@IsBoolean` 이 문자열을 400 으로 거절. 같은 함정을 이미 아는 코드가 있었다(`audit-log-query.dto.ts` 의 `success` — 쿼리스트링은 항상 문자열).
**§8 후보로 남긴다:** 본문 boolean 필드 13곳(카테고리 공개 여부 · 비밀 문의 · 이벤트 상품 · rememberMe · ops 플래그들)이 같은 변환을 받는다 — 화면은 boolean 을 보내고 대부분 관리자 전용이라 위험은 낮다.

### 5-2. 동의의 감사 로그 IP 가 `unknown`
감사 로그를 열어 보니 SDK 경로(등록·토큰)는 IP 가 찍히는데 **`OAUTH_CODE_ISSUED` 만 `unknown`**. 요청 문맥(AsyncLocalStorage) 미들웨어를 SDK 경로에만 붙였고, 동의 API 는 Nest 라우트라 그 범위 밖이었다.
"누가 어디서 허용했나"는 감사에서 제일 중요한 줄이다 → 컨트롤러가 `@Ip()`·UA 를 문맥에 실어 provider 를 부른다. 수정 뒤 `OAUTH_CODE_ISSUED | ::1 | Mozilla/5.0 …`(허용을 누른 브라우저).
남는 한계: 운영에서는 동의 API 가 Vercel 프록시(`/api/*`)를 지나 IP 가 Vercel 쪽 주소다 — 이미 알려진 "손님 IP 복원 4b" 과제와 같은 문제(`03-infra-nginx.md` §10).

## 6. 확인 방법 — 세 겹

| 겹 | 무엇을 | 어디서 |
|---|---|---|
| 단위·RTL | 컨트롤러 역할 분기 · 화면 상태 10가지(확인된/자칭 · 허용/거절 · 허용 불가 · 만료 · 바깥 주소면 이동 안 함 · 로그인 확인 중) | CI |
| HTTP e2e | 동의 API 경계 — 대기 요청을 **Redis 에 직접 심어** 플래그 없이 | CI |
| 브라우저 | 진짜 /authorize → 로그인 → 동의 → 콜백 → /token, axe | 로컬 스크립트(운영 빌드 3100 + 마이그레이션된 pgvector DB) |

브라우저 확인 첫 실행에서 "refresh 회전" 이 실패했다 — 스크립트가 **code 재사용을 먼저** 시도해서 서버가 그 code 의 가족(방금 받은 refresh 포함)을 폐기했기 때문. 결함이 아니라 D8 이 HTTP 로도 동작한다는 증거라, 순서를 바꿔 "회전 → code 재사용 → 최신 refresh 도 죽는다"를 단언으로 남겼다.

## 7. 스스로 답해 볼 질문 (답)

1. **클라이언트 이름을 왜 믿으면 안 되나?** — DCR 은 공개 엔드포인트라 누구든 `client_name: "Claude Code"` 로 등록할 수 있다. 이름을 신원처럼 크게 보여 주면 동의 피싱의 미끼가 된다. 확인 가능한 것은 CIMD 의 **도메인**(claude.ai 가 그 문서를 내줬다)뿐이다. 그래서 화면은 두 경우를 시각적으로 갈라 보여 준다.
2. **동의 API 를 쿠키 인증으로 만들었다면 무엇을 더 막아야 했나?** — 브라우저는 쿠키를 다른 사이트의 요청에도 자동으로 싣는다(SameSite=Lax 면 최상위 GET 이동까지). 그러면 ① CSRF 토큰(또는 Origin·Sec-Fetch-Site 검사) ② SameSite=Strict ③ 결정 API 를 POST 로만 ④ 요청 id 를 그 브라우저 세션에 묶기 — 를 따로 해야 한다. Bearer 는 스크립트가 명시적으로 붙여야 실리므로 ①이 구조적으로 필요 없다. 대신 Bearer 토큰을 읽는 XSS 는 더 아프다(그래서 CSP 가 중요하다).
3. **(추가) 동의 링크가 새면?** — 링크(요청 id)를 가진 사람이 관리자로 로그인해 허용하면 code 는 **그 사람 PC 의 루프백**으로 간다. 흐름을 시작한 쪽(링크를 흘린 쪽)의 PC 가 아니다. 그리고 code 만으로는 안 된다 — 시작한 쪽만 아는 PKCE verifier 가 있어야 토큰으로 바뀐다.
