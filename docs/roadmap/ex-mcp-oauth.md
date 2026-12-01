# MCP OAuth 2.1 — Claude Code 를 비밀번호 없이 브라우저 로그인으로 연결한다 (인증 학습 트랙)

작성일: 2026-12-01. **상태: 완료 — 운영 켬(2026-12-02, main `26e5372`, PR #88).** Claude Code 가 운영에 OAuth(CIMD)로 연결돼 있고 PC 의 관리자 비밀번호 환경변수는 지웠다(§9 5단계). 선행 문서 `ex-mcp-practice.md`(MCP 서버 1단계·운영 배포 `7f4ad87`).
표준 대조(2026-12-01 검토): 인가 코드 + PKCE S256 · redirect 정확 일치(루프백 포트 예외, RFC 8252) · 보호 리소스 메타데이터(RFC 9728) · 인가 서버 메타데이터(RFC 8414) · 동적 등록(RFC 7591) · audience 결속(RFC 8707) · refresh 회전(OAuth 2.1) · 폐기(RFC 7009) · JWT 액세스 토큰 형식(RFC 9068) · 보안 모범 사례(RFC 9700: 코드 재사용 시 토큰 폐기, refresh 절대 수명)를 따른다. **현업과 다른 점**: 현업은 인가 서버를 손으로 짜지 않고 IdP·검증된 라이브러리를 쓴다 — 이 트랙은 학습이 목적이라 직접 구현하되, 규격 검증은 SDK 핸들러에 맡기고 우리 코드는 거절 시나리오 e2e 로 고정한다.

## 0. 목표

### 시연 가능한 결과 (이것까지만 "완료"로 적는다)

```
claude mcp add --transport http shop https://api.ansmoon.dev/v1/admin/mcp
→ /mcp 에서 Authenticate → 브라우저에 shop.ansmoon.dev 동의 화면
→ (로그인 안 돼 있으면 로그인) → "허용" → Claude Code 로 돌아와 도구 6개 사용
→ 15분이 지나도(토큰 만료) 다시 로그인하지 않고 계속 동작
```

같은 서버에 **Claude Code 가 아닌 두 번째 MCP 클라이언트**(MCP Inspector)도 같은 방식으로 붙는다 — "표준을 따랐다"의 증거.

### 학습 목표

로그인은 백엔드·프론트 모두에서 가장 기본이면서 가장 어려운 분야다. 이 트랙은 **이미 만든 웹 로그인(JWT·refresh 회전·BFF·모바일 분기)을 OAuth 의 언어로 다시 읽고**, 그 위에 "제3자 위임"을 직접 구현해 본다. 각 단계에 학습 목표와 "스스로 답해 볼 질문"을 둔다(§5). 학습 노트는 `docs/learning/oauth/` 에 단계마다 남긴다.

## 1. 지금 → 바꾼 뒤

| 항목 | 지금(`headersHelper`) | 바꾼 뒤(OAuth 2.1) |
|---|---|---|
| 연결 절차 | 저장소 받기 → 비밀번호 환경변수 → `add-json … headersHelper` → VS Code 재시작 | `claude mcp add` 한 줄 → 브라우저 로그인 |
| PC 에 남는 비밀 | **관리자 비밀번호 평문**(사용자 환경변수) | 토큰만(만료·폐기 가능), 비밀번호 없음 |
| 토큰 범위 | **웹 관리자 토큰 그대로** — 승인·정산 등 모든 관리자 API 호출 가능 | **MCP 전용(audience)·조회 전용(scope)** — 웹 API 에선 무효 |
| 붙을 수 있는 클라이언트 | Claude Code 만(`headersHelper` 는 Claude Code 전용 기능) | OAuth 를 지원하는 MCP 클라이언트 전부 |
| 401 응답 | 본문만 — 클라이언트가 OAuth 로 착각해 `/register` 404 | `WWW-Authenticate` + 리소스 메타데이터 주소 |
| 감사 | 서버 로그 `[mcp] tools/call` 만 | 동의·토큰 발급·재사용 감지·폐기를 `audit_logs` 에 |

## 2. 이미 있는 재료 → OAuth 에서의 자리 (복습 지도)

| 이미 만든 것 | 위치 | OAuth 에서의 자리 | 새로 붙는 것 |
|---|---|---|---|
| 비밀번호 검증 + 로그인 레이트리밋 | `auth.service.ts login` | `/authorize` 의 로그인 단계 — **그대로 재사용**(웹 로그인 화면으로 보낸다) | 로그인 뒤 동의 단계 |
| access JWT 15분 + `jti` + 블랙리스트 + `sessions-revoked-at` | `auth.service.ts` 360~425 · `verifyAccessToken` 601 | access token 발급·검증 | `aud`·`scope`·`client_id` 클레임, 별도 서명 키 |
| refresh: `tokenId` + 해시 저장 + 사용 시 회전 | `auth.service.ts refresh` 433~ | refresh_token grant | 클라이언트별 "가족"(family) + **재사용 감지** |
| 비밀번호 변경 시 전 세션 폐기 | `revokeAllSessions` ← `user.service.ts changePassword` | 토큰 폐기 정책 · `/revoke` | OAuth 토큰도 같이 죽는가(D11) |
| RN 앱 `X-Client: mobile` — 쿠키를 못 쓰니 refresh 를 본문으로 | `auth.controller.ts` | **public client** 문제(비밀을 못 숨기는 앱) | 그 해법이 **PKCE** |
| 웹 BFF — Next route handler 가 refresh 쿠키를 Vercel 도메인으로 재발급 | `frontend/src/app/api/auth/*` | 브라우저 앱용 BFF 패턴(confidential client) | 확인만 — 이미 권고 구조 |
| 역할 + `DemoAccountGuard` | `auth/guards` | scope 와의 구분: 실제 권한 = 역할 ∩ 허락한 scope | scope `mcp:read` |
| 401 → 갱신 · 탭 간 Web Locks | `lib/axios/axios-http-client.ts`, `service/auth-session.ts` | 클라이언트의 토큰 관리 | 이번엔 Claude Code 가 하는 일을 서버 쪽에서 본다 |
| 로그인 후 이동 경로 검사 | `components/forms/LoginForm.tsx safeRedirectPath` | redirect_uri 검증(열린 리다이렉트) | 정확 일치 + 루프백만 허용(D6) |

`ex-security-api-boundary.md` §8 "다음 후보" 중 세 개가 이 트랙의 필수 항목과 겹친다 — **refresh 재사용 감지 복구**(0단계) · **로그인 후 이동 경로의 탭·개행**(3단계) · **로그인 CSRF**(OAuth `state`·동의 API 설계로 다룬다, D9).

## 3. 설계도

```
 Claude Code(내 PC)                 api.ansmoon.dev (Nest 백엔드 = 인가 서버 + 리소스 서버)        shop.ansmoon.dev (Next)
 ────────────────                  ─────────────────────────────────────────────              ─────────────────────
 ① POST /v1/admin/mcp (토큰 없음) ─▶ 401 + WWW-Authenticate: resource_metadata=".../.well-known/oauth-protected-resource/v1/admin/mcp"
 ② GET 보호 리소스 메타데이터     ─▶ { authorization_servers: ["https://api.ansmoon.dev"] }
 ③ GET /.well-known/oauth-authorization-server ─▶ { authorize, token, register, revoke 주소 }
 ④ POST /register (동적 등록)     ─▶ client_id  (redirect_uri 는 루프백만 — D6)
 ⑤ 브라우저: GET /authorize?client_id&redirect_uri=http://localhost:PORT/callback&code_challenge(S256)&state&resource
                                     SDK 가 파라미터 검증 → provider.authorize: 대기 요청을 Redis 에 저장
                                   ─▶ 302 ──────────────────────────────────────────────────▶ /oauth/consent?request=<id>
                                                                                              (로그인 안 됐으면 /login?redirect=…)
                                     GET  /v1/oauth/requests/:id   ◀── 동의 화면이 내용 조회 ──
                                     POST /v1/oauth/requests/:id/decision {approve} ◀── "허용" ──
                                     → 일회용 code 생성(Redis, 5분) → { redirectUrl } ──▶ location.assign(redirectUrl)
 ⑥ 브라우저가 http://localhost:PORT/callback?code&state 로 이동 → Claude Code 가 받음
 ⑦ POST /token (code + code_verifier) ─▶ SDK 가 PKCE 대조 → access(15분, aud=MCP, scope=mcp:read) + refresh(회전)
 ⑧ POST /v1/admin/mcp (Bearer access) ─▶ McpOAuthGuard → 역할·데모 재확인 → 도구 실행
 ⑨ 15분 뒤 401 → POST /token (refresh_token) ─▶ 새 access + 새 refresh(옛것 폐기, 재사용 시 가족 전체 폐기)
```

SDK 가 주는 것: `mcpAuthRouter`(①의 메타데이터 2개 + `/authorize`·`/token`·`/register`·`/revoke`, 요청 검증, PKCE S256 대조, 루프백 포트 완화, 엔드포인트별 레이트리밋). **우리가 채우는 것**: `OAuthServerProvider` 의 `clientsStore`·`authorize`·`challengeForAuthorizationCode`·`exchangeAuthorizationCode`·`exchangeRefreshToken`·`verifyAccessToken`·`revokeToken` + 동의 화면 + 동의 API + MCP 가드.

## 4. 결정

| # | 결정 | 이유 | 버린 대안 |
|---|---|---|---|
| D1 | **우리 백엔드가 인가 서버까지 맡는다**(AS = RS, issuer `https://api.ansmoon.dev`) | 학습이 목적 — 토큰 발급·회전·폐기를 직접 짠다. 사용자 계정이 이미 우리 DB 에 있어 계정 연결 문제가 없다 | 외부 IdP(Auth0 등): 코드는 적지만 핵심을 남이 한다 + 계정 연결·콘솔 설정·무료 한도 |
| D2 | SDK `mcpAuthRouter` 를 `main.ts` 에서 **앱 루트**에 `expressApp.use` 로 붙인다(`/v1` 밖). **위치는 `NestFactory.create` 직후, `enableCors` 보다 앞**(1단계 실측: 뒤에 붙이면 브라우저 출처의 메타데이터·`/register`·`/token` 이 전역 CORS 에 걸려 500) | SDK 가 "루트에 설치"를 요구. nginx 는 443 `location /` 로 전부 넘겨 변경 없음. Nest 전역 파이프·Throttler 밖이라 검증·제한은 SDK 가 한다 | Nest 컨트롤러로 엔드포인트를 직접 구현: 규격 검증을 다시 짜야 한다 |
| D3 | 동의 화면은 **Next.js 페이지**(`shop.ansmoon.dev/oauth/consent`) | 이미 있는 웹 로그인 세션을 그대로 쓴다(로그인돼 있으면 바로 동의). 프론트 지원자로서 보여줄 부분. 백엔드 HTML 은 helmet CSP·CSRF 를 따로 풀어야 한다 | 백엔드가 HTML 폼 렌더 |
| D4 | 동의 결정은 **`fetch` POST → `{ redirectUrl }` → `location.assign`** | 프론트 CSP `form-action 'self'` 가 폼 제출의 리다이렉트(→ localhost)를 막는다. 결정 API 는 `authClient`(Bearer, 쿠키 아님)라 CSRF 면역 | 폼 POST → 302 |
| D5 | access token = **별도 비밀키**(`MCP_OAUTH_ACCESS_SECRET`) HS256 JWT, 15분, **RFC 9068(JWT 액세스 토큰) 형식** — 헤더 `typ: at+jwt`, 클레임 `iss`·`aud`(=MCP URL)·`sub`·`client_id`·`iat`·`exp`·`jti`·`scope: "mcp:read"` + `roles`. 검증은 `typ` 까지 확인 | 비밀키가 달라 웹 가드에선 **구조적으로** 무효 — "MCP 토큰으로 웹 관리자 API" 가 원천 차단. `typ` 검사는 다른 종류의 JWT(예: refresh·id 토큰)를 access 로 착각하는 혼동을 막는다. 15분은 웹과 같은 정책. 대칭키는 발급자 = 검증자(AS = RS)라 충분 — 검증 서버가 분리되면 비대칭키 + JWKS 로 | 웹과 같은 키 + `aud` 검사만: 웹 가드 전부에 aud 검사를 넣어야 하고 하나라도 빠지면 뚫린다 · RS256 + JWKS: 지금은 공개키를 받을 다른 서버가 없다 |
| D6 | **클라이언트 등록 = DCR(루프백 redirect 만) + CIMD(허용 목록)**(2026-12-01, 1단계 실측 후 결정). DCR 은 redirect_uri 를 루프백(`localhost`·`127.0.0.1`·`[::1]`, http)으로 제한. CIMD 는 client_id URL 이 허용 목록(`MCP_OAUTH_CIMD_CLIENTS`, 기본 `https://claude.ai/oauth/claude-code-client-metadata` 하나)에 있을 때만 문서를 가져오고(시간 제한·캐시), 문서의 `client_id` 가 URL 과 같고 redirect 가 루프백일 때만 받는다. 메타데이터에 `client_id_metadata_document_supported: true` 를 직접 더한다(SDK 서버는 CIMD 를 모른다) | **루프백 제한**: 공격자가 자기 서버를 redirect_uri 로 등록하고 관리자에게 동의 링크를 보내면(동의 피싱) code 가 공격자에게 간다. 루프백만 받으면 code 는 **동의한 사람의 PC** 로만 간다 — CIMD 문서에도 같은 검사를 건다(누구나 자기 https 주소에 문서를 올릴 수 있다). **CIMD**: 스펙 SHOULD, Claude Code 는 광고하면 CIMD 를 쓴다(실측) — 동의 화면에서 신원을 **도메인으로** 보여 줄 수 있다(DCR 의 `client_name` 은 자칭). 허용 목록이라 임의 URL 을 가져오는 SSRF 가 없다. DCR 은 SDK 클라이언트·Inspector 용으로 남긴다 | 비루프백 전부 허용 + 동의 화면 경고만: 사람의 주의에 기댄다 · DCR 만: Claude Code 신원을 확인할 길이 없다 · CIMD 를 아무 URL 이나: 서버가 남의 주소를 가져오는 SSRF 표면 + DCR 클라이언트를 못 받는다. (claude.ai 웹 커넥터의 https 콜백은 나중에 허용 목록 env 로) |
| D7 | refresh token = **불투명 랜덤 문자열**(32바이트), DB 에 해시만. `family_id` 로 묶어 회전, **이미 회전된 토큰이 다시 오면 가족 전체 폐기** + 감사 로그. 개별 토큰 30일 + **가족 절대 수명 90일**(그 뒤엔 다시 브라우저 로그인) | OAuth 2.1 이 public client 에 회전 또는 송신자 제한을 요구. 절대 수명은 RFC 9700 의 "오래된 refresh 만료" 권고 — 회전만 하면 30일마다 연장돼 영원히 산다. 0단계에서 웹 refresh 의 재사용 감지를 먼저 고쳐 같은 패턴을 익힌다 | refresh 를 JWT 로: 폐기하려면 어차피 저장소가 필요 · 절대 수명 없음: 한 번 동의로 무기한 |
| D8 | 저장소: `oauth_clients`·`oauth_refresh_tokens` = **DB**(마이그레이션), 대기 요청(10분)·인가 코드(5분, 일회용) = **Redis**. 코드를 토큰으로 바꿀 때 "코드 → 발급한 `family_id`" 를 Redis 에 코드 수명보다 길게(예: 1시간) 남겨, **이미 쓴 코드가 다시 오면 그 코드로 발급한 가족까지 폐기** | 오래 사는 것은 DB, 짧게 사는 일회용은 TTL 이 있는 Redis. 코드 재사용은 "코드가 새어 나가 누군가 먼저 바꿨다"는 신호라 RFC 9700 이 그 토큰의 폐기를 권고(SHOULD) — 거절만 하면 먼저 바꾼 쪽(공격자일 수 있다)이 토큰을 계속 쓴다 | 전부 DB: 만료 청소가 필요 · 코드 재사용 시 거절만 |
| D9 | 동의 API(`/v1/oauth/requests/:id`, `…/decision`)는 **로그인 필수 + 관리자·비데모만 허용**. 요청 id 는 32바이트 랜덤·일회용. `state` 는 클라이언트 것을 그대로 돌려준다 | 동의 단계가 사실상 "관리자 권한을 남에게 주는" 순간 — 웹 가드와 같은 기준. 로그인 CSRF 숙제(§8)를 이 API 설계로 다룬다 | 비관리자도 동의 가능 → MCP 가드에서 거절: 쓸모없는 토큰이 발급된다 |
| D10 | MCP 라우트는 플래그 `MCP_OAUTH_ENABLED` 가 켜지면 **OAuth 토큰만** 받는다(웹 토큰은 401 + `WWW-Authenticate`). 가드는 Nest 가드로 짜고 헤더 형식은 SDK `requireBearerAuth` 와 같게(테스트로 고정) | 전환 중 롤백이 플래그 하나. Nest 가드면 `RolesGuard`·`DemoAccountGuard`·Throttle 체인과 role-boundary e2e 가 그대로 산다 | SDK `requireBearerAuth` 를 express 미들웨어로: Nest 가드 체인 밖이라 역할·데모 확인을 따로 해야 한다 |
| D11 | 비밀번호 변경(`revokeAllSessions`) 시 **OAuth refresh 도 전부 폐기**, access 는 기존 `sessions-revoked-at` 검사를 MCP 가드에도 적용 | "비번 바꿨는데 Claude Code 는 계속 된다"는 사용자 기대와 어긋난다 | 따로 관리: 탈취 대응 수단이 하나 빠진다 |
| D12 | scope 는 `mcp:read` 하나. refresh 때 **역할을 DB 에서 다시 읽어** 관리자가 아니면 거절 | 도구가 전부 조회. 웹 refresh 와 같은 원칙(역할은 갱신 때 반영) | scope 를 도구별로: 지금은 이득이 없다 |

## 5. 단계

각 단계는 **학습 → 구현 → 확인** 순서. 단계마다 학습 노트(`docs/learning/oauth/NN-*.md`)를 남기고, 커밋·PR 은 매번 사용자 승인.

### 0단계 — 웹 refresh 재사용 감지 복구 (선행, 별도 PR)

- **학습**: refresh 회전이 왜 필요한가, 재사용 감지가 무엇을 막는가(탈취된 refresh 를 공격자와 사용자가 둘 다 쓰는 순간), 오탐(다중 탭 동시 갱신·응답 유실 후 재시도)과의 트레이드오프.
- **구현**: 지금은 Redis 검사(`isRefreshTokenValid`)가 먼저 401 을 내서 DB 의 감지 분기(`auth.service.ts` 467~481)가 **실행되지 않는다**(§8). 순서·근거를 고치고, 오탐 완화(유예 시간 또는 직전 토큰 1회 허용 중 택1). → **결정(2026-12-01): 유예 10초, 유예 안에서도 토큰은 주지 않는다**(§9, 학습 노트 00).
- **확인**: 실패 테스트 먼저(지금 코드로 "재사용 → 전 세션 폐기"가 안 되는 것을 e2e 로) → 수정 → 통과. 다중 탭 오탐이 없는지 기존 Web Locks 경로로 확인.
- **질문**: 단위 테스트는 왜 이 결함을 못 잡았나? 감지 후 "전 세션 폐기"는 공격자와 사용자 중 누구를 더 불편하게 하나?

### 1단계 — 걷는 해골(로컬 스파이크, 머지하지 않음)

- **학습**: 인가 코드 + PKCE 흐름을 손으로 — `code_verifier` 를 만들고 S256 으로 `code_challenge` 를 계산해 curl 로 `/authorize` → `/token` 을 직접 친다. SDK `handlers/authorize.js`·`token.js` 를 읽는다.
- **구현**: 메모리 저장소 + **자동 허용**(로그인·동의 없음) provider 로 `mcpAuthRouter` 를 붙이고, MCP 라우트가 그 토큰을 받게 한다.
- **확인(호환성 위험을 먼저 없앤다)**: 로컬 Claude Code `claude mcp add --transport http` → `/mcp` Authenticate → 도구 호출까지. 같이 확인할 것: ① Claude Code 가 보내는 등록 본문·`resource` 파라미터·콜백 포트·요청하는 `MCP-Protocol-Version` ② **클라이언트 등록 방식** — 2025-11 MCP 스펙 개정에서 Client ID Metadata Document(클라이언트 ID = 메타데이터 문서 URL)가 권장되고 동적 등록(DCR)은 하위 호환용으로 내려간 것으로 안다(**미확인** — 스펙 원문과 SDK 1.32.2 지원 여부를 확인). Claude Code 는 이미 DCR 을 시도했다(`/register` 404, 2026-12-01). 실측 결과로 "DCR 만 / 둘 다" 를 정하고 D6 루프백 제한을 어느 쪽에 거는지 적는다 ③ SDK 라우터(자체 express 5.3.0)가 Nest 의 express 5.2.1 앱에 문제없이 붙는가 ④ SDK 레이트리밋이 `trust proxy` 를 따라 손님 IP 로 세는가 ⑤ MCP Inspector 도 붙는가.
- **질문**: PKCE 가 없으면 무엇이 뚫리나? 루프백은 왜 포트를 무시해도 안전한가?

### 2단계 — 저장소·토큰 (백엔드)

- **학습**: audience·scope·client 결속, 불투명 토큰 vs JWT, 회전 가족.
- **구현**: 마이그레이션(`oauth_clients`·`oauth_refresh_tokens`) + `OAuthProvider`(Nest 서비스) — `clientsStore`(D6 루프백 검사), 코드 발급·교환(D8), access 발급(D5), refresh 회전·가족 폐기(D7), `revokeToken`, `revokeAllSessions` 연동(D11), 감사 로그(`AuditAction` 에 OAuth 항목 추가 — 컬럼이 varchar 라 마이그레이션 불필요).
- **확인**: 단위 테스트 — 코드 재사용 거절 **+ 그 코드로 발급한 가족 폐기**(D8) · redirect_uri 불일치 · PKCE 불일치 · 만료 코드 · refresh 회전 · **재사용 → 가족 전체 폐기** · 가족 절대 수명 초과 거절(D7) · 비관리자 refresh 거절 · 비번 변경 후 refresh 거절 · access 의 `typ`·`aud`·`iss` 중 하나라도 다르면 거절(D5). 변이 확인(핵심 분기를 끄면 실패).
- **질문**: refresh 를 DB 에 해시로만 두는 이유는? 가족 폐기 대신 해당 토큰만 폐기하면 무엇이 남나? 코드 재사용 때 거절만 하면 누가 이득을 보나?

### 3단계 — 동의 화면 + 동의 API (프론트 + 백엔드)

- **학습**: 동의 피싱, 클릭재킹(이미 `frame-ancestors 'none'`), 열린 리다이렉트, 로그인 CSRF.
- **구현(백엔드)**: `provider.authorize` → Redis 대기 요청 → `FRONTEND_URL/oauth/consent?request=<id>` 302. `GET /v1/oauth/requests/:id`(표시용: 클라이언트 이름 — **자칭**이라고 표시, redirect 호스트, scope 설명, 만료까지 남은 시간) · `POST …/decision {approve}`(DTO, D9) → 코드 생성 → `{ redirectUrl }`. 거절이면 `error=access_denied`.
- **구현(프론트)**: `app/(auth)/oauth/consent/page.tsx` + `service/oauth.ts` + query options. 상태: 로딩 · 로그인 필요(`useRequireAuth` 가 쿼리 포함 `/login?redirect=`) · 관리자 아님/데모(거절만) · 만료된 요청 · 정상(허용/거절). 허용 → `location.assign`(D4). `safeRedirectPath` 의 탭·개행 처리(§8)를 같이 고친다.
- **확인**: RTL(상태별 화면) · Playwright 1건(로그인 → 동의 → 콜백 URL 로 이동) · axe 위반 0 · 프론트 `eslint .` 에러 0.
- **질문**: 클라이언트 이름을 왜 믿으면 안 되나? 동의 API 를 쿠키 인증으로 만들었다면 무엇을 더 막아야 했나?

### 4단계 — MCP 라우트 전환 + 보안 경계

- **구현**: `McpOAuthGuard`(D10 — 서명·`iss`·`aud`·`scope`·만료·`sessions-revoked-at`, 실패 시 `WWW-Authenticate: Bearer error=…, resource_metadata=…`) · 플래그 분기 · 보호 리소스 메타데이터.
- **확인**:
  - e2e 새 스펙 `backend-e2e/src/security/mcp-oauth.e2e.spec.ts` — 스크립트 클라이언트로 전체 흐름(등록 → 인가 → 동의 API → 토큰 → MCP 호출 → 갱신 → 폐기)과 거절 경우: 비루프백 등록 · 코드 재사용 · PKCE 불일치 · 다른 클라이언트의 코드 · refresh 재사용(가족 폐기) · **웹 토큰으로 MCP 401** · **MCP 토큰으로 웹 관리자 API 401** · 만료 · 비번 변경 뒤 · 데모 관리자 동의 403.
  - role-boundary: CI `security-e2e` 에 두 플래그를 켜고 MCP 3라우트 기대값을 "웹 토큰은 역할과 무관하게 401" 로 바꾼다.
  - `ex-mcp-practice` 의 엣지 점검 스크립트를 OAuth 토큰으로 다시 돌린다.
  - 운영 이미지 A/B(옛/새 이미지, 같은 env, 별도 redis) — `backend_e2e_harness` 메모의 방법.
- **질문**: 토큰 검증에서 `aud` 를 빼먹으면 어떤 토큰이 통과하나?

### 5단계 — 배포 · 연결

- 배포 전 확인(4단계에서 이동): 운영 이미지 A/B — 옛/새 이미지를 같은 env·별도 redis 로 띄워 backend-e2e(플래그 off·on 각각), 부팅 시 `MCP_OAUTH_ACCESS_SECRET` 검사, SDK 라우터가 이미지에 들어갔는지.
- 순서(백엔드 수동 배포, 프론트는 머지 즉시): ① **마이그레이션 먼저**(`migrate.js` — 2단계부터 비밀번호 변경·웹 재사용 감지가 플래그와 무관하게 `oauth_refresh_tokens` 를 건드린다. 표 없이 새 코드가 뜨면 비밀번호 변경이 500) ② 백엔드 머지·배포(플래그 off — 엔드포인트 없음) ③ 프론트 머지(동의 화면 — 들어올 요청이 아직 없음) ④ EC2 `.env` 에 `MCP_OAUTH_ENABLED=true`·`MCP_OAUTH_ACCESS_SECRET` → 재시작 ⑤ 운영 메타데이터·401 헤더 확인.
- Claude Code: `shop-prod`(headersHelper) 제거 → `claude mcp add --transport http shop https://api.ansmoon.dev/v1/admin/mcp --scope user` → Authenticate → 질문 3개 + 15분 뒤 재질문. MCP Inspector 로 두 번째 클라이언트 확인.
- 정리: 사용자 환경변수 `SHOP_MCP_EMAIL/PASSWORD` **삭제**(PC 에서 비밀번호 제거가 이 트랙의 결과물 중 하나), `scripts/mcp/admin-token-header.mjs` 는 로컬 개발용으로 남길지 결정.
- 롤백: 플래그 off → MCP 라우트는 다시 웹 토큰(headersHelper) 방식.

### 6단계 — 문서 · 학습 정리

- 이 문서 §9 결과, `ex-security-api-boundary.md`(새 라우트 분류 — `/authorize` 등은 `/v1` 밖, 동의 API 2개는 화면이 부름 → 분모 95 → 97), §8 후보 3개 상태 갱신, `ex-mcp-practice.md` 6단계(보류 중) 같이 마무리.
- `docs/learning/oauth/` 노트를 하나의 흐름으로 묶는다: "우리 웹 로그인 → 같은 부품의 OAuth 이름 → 제3자 위임에서 새로 생긴 것".
- 이력서 문구는 사용자가 정한다.

## 6. 측정 항목 (전/후)

| 항목 | 전 | 목표 | 후(실측, 2026-12-02) |
|---|---|---|---|
| PC 에 저장된 관리자 비밀번호 | 1(평문 환경변수) | 0 | **0** — `SHOP_MCP_EMAIL/PASSWORD` 사용자 환경변수 삭제 → VS Code 재시작 뒤에도 `shop` 질문 정상 |
| MCP 에 쓰는 토큰으로 부를 수 있는 웹 관리자 API | 관리자 전용 라우트 35개 전부(MCP 3개 제외, `list-api-surface.mjs` 2026-12-01) | 0 | **0** — MCP access 는 전용 키라 웹 가드에서 서명부터 무효(구조). e2e 는 표본 4개(`/admin/dashboard/kpi`·`/admin/audit-logs`·`/auth/me`·`/admin/assistant/chat`) 401 로 고정 |
| 연결 가능한 MCP 클라이언트(실측) | Claude Code 1 | Claude Code + MCP Inspector 2 | **2** — Claude Code(운영·로컬) + MCP 공식 SDK 클라이언트(로컬, 1단계). **Inspector 는 미확인**(npx 실행이 세션 권한에서 거부) |
| 연결 절차 | 4단계(저장소·환경변수·등록·재시작) | 2단계(등록·브라우저 로그인) | **2단계** — `claude mcp add --transport http shop …` → `/mcp` Authenticate(브라우저 로그인·허용) |
| refresh 재사용 시 대응(웹) | 감지 분기 미실행 | 가족(전 세션) 폐기 + 감사 로그 | **전 세션 폐기 + 감사 로그**(유예 10초) — `security/refresh-reuse` 9건, 다중 탭 오탐 0 |
| OAuth 거절 시나리오 e2e | — | §5 4단계 목록 전부 | **목록 전부 + HTTP 엣지** — `security/mcp-oauth` 25 · `security/oauth-consent` 6, CI security-e2e 에서 OAuth 켠 채로 |

## 7. 하지 않는 것

| 하지 않는 것 | 이유 |
|---|---|
| OpenID Connect(`id_token`·userinfo) | 사람 신원을 클라이언트에 알려줄 필요가 없다(도구만 쓴다). 학습 노트에서 차이만 정리 |
| 비루프백 redirect_uri(claude.ai 웹 커넥터 등) | D6. 필요해지면 허용 목록 env 로 |
| "연결된 앱" 관리 화면(사용자가 토큰 폐기) | 시연 범위 밖 — 후보로 남긴다(프론트 과제로 좋다) |
| 쓰기 도구·scope 세분화 | 도구가 전부 조회(D12) |
| 웹 로그인 자체를 OAuth 로 바꾸기 | 이 트랙은 MCP 위임만. 웹은 0단계 수정까지 |

## 8. 위험 · 미확인 (1단계 스파이크에서 먼저 본다)

- ~~Claude Code 의 OAuth 클라이언트 동작~~ → 1단계 실측(§9, 학습 노트 01 §3).
- ~~MCP 스펙 개정의 등록 방식~~ → 스펙 2025-11-25 원문 확인: CIMD 는 클라이언트·서버 모두 SHOULD, DCR 은 MAY(하위 호환). SDK 1.32.2 **서버**는 CIMD 를 모른다(클라이언트만 지원). Claude Code 는 광고하면 CIMD 를 쓴다(실측).
- ~~SDK 라우터를 Nest 앱에 붙였을 때~~ → 정상. 단 `enableCors` 보다 먼저 붙인다(노트 01 §4-3).
- ~~SDK 레이트리밋의 IP~~ → `TRUST_PROXY_HOPS=1` 에서 손님 IP(XFF 마지막 값)로 센다. 프로세스 메모리라 재시작 시 초기화.
- 동적 등록이 공개 엔드포인트 — SDK 기본 20회/시간 + 오래된 미사용 클라이언트 정리(크론) 필요 여부.
- 동의 API 는 Vercel 프록시(`/api/*`)를 거친다 — POST 에 `Origin` 이 붙으므로 `CORS_ORIGINS` 에 프론트 도메인 필요(이미 있음). 로컬 3100 확인 때 함정(CLAUDE.md §9).

## 9. 결과 기록 (진행하며 채운다)

| 단계 | 날짜 | 결과 | 비고 |
|---|---|---|---|
| 0 웹 refresh 재사용 감지 | 2026-12-01 | 로컬 완료(미배포). 실패 테스트 먼저: 새 e2e `security/refresh-reuse` 9건 중 수정 전 4~5 실패(감사 로그 0행·후속 토큰 201·다른 기기 refresh 201·access 200 + **계획에 없던 발견: 같은 토큰 동시 5건 → 5건 모두 발급**) → 수정 후 9/9(3회) · backend-e2e 전체 15 스위트 115건 · 단위 71건 · 변이 4/4 검출 · 다중 탭(운영 빌드, Web Locks) 3/3 재사용 기록 0 | 결정 = **유예 10초(A)**: 유예 안 401 만(새 토큰 없음) + `token_reuse_within_grace` 기록, 밖은 `revokeAllSessions` + `token_reuse_detected`. 직전 토큰 1회 허용(B)은 "피해자가 쉬는 동안" 감지를 면제해 버림. DB 단일 장부(Redis refresh 키 삭제)·조건부 UPDATE 원자 회전·`lastUsedAt` 으로 회전/로그아웃 구분(마이그레이션 없음). 남는 비용: Web Locks 미지원 브라우저의 동시 갱신은 로그아웃(BFF 가 쿠키 삭제). `auth.integration.spec` 은 무관하게 원래 깨져 있음(AuditService DI). 노트 `docs/learning/oauth/00-refresh-reuse-detection.md` |
| 1 걷는 해골 | 2026-12-01 | 로컬 스파이크(브랜치 `spike/mcp-oauth-skeleton`, 머지 안 함). **Claude Code 2.1.332 연결 성공** — `/mcp` Authenticate → 도구 호출, 5분·13분 뒤 재질문 브라우저 없이. ① DCR 본문(public client, `localhost:임의포트/callback`, 자칭 이름) · `resource` 를 authorize·token·refresh 모두에 · 프로토콜 버전 `2026-07-28` 시도 후 `2025-11-25` 로 협상 ② **CIMD 를 광고하면 Claude Code 는 CIMD 사용**(client_id `https://claude.ai/oauth/claude-code-client-metadata`, `/register` 안 부름) ③ SDK 라우터 정상 — 단 **전역 CORS 앞**에 붙여야 브라우저 출처의 메타데이터·`/register`·`/token` 이 500 이 아니다 ④ `TRUST_PROXY_HOPS=1` 에서 손님 IP 로 셈 ⑤ MCP SDK 클라이언트 연결·만료 뒤 조용한 갱신(Inspector 화면은 npx 실행이 권한 거부 — 미확인). 갱신 시점: 남은 수명이 기준(120~890초 사이) 미만이면 요청 직전에 미리 | 노트 `docs/learning/oauth/01-walking-skeleton.md` · 스크립트 `scripts/mcp-oauth/{pkce-by-hand.sh,sdk-client.mjs}`. 서버가 등록을 잃으면 Claude Code 는 스스로 재등록하지 않고 `/mcp` 재인증을 요구 → 저장은 DB(D8). 결정(2026-12-01): 등록 = DCR + CIMD 허용 목록(D6) · 스파이크는 머지하지 않고 참고 브랜치로만 커밋(2단계에서 검증된 조각 — 붙이는 위치·401 형식·CIMD 확장 — 을 다시 쓴다). 스크립트는 스파이크 브랜치에만 있다 |
| 2 저장소·토큰 | 2026-12-01 | 로컬 완료(미배포·미mount). 새 모듈 `backend/src/oauth/` — 표 2개(손으로 쓴 마이그레이션) · provider(대기 요청·코드 1회 소비·access JWT `at+jwt`·refresh 가족 회전·절대 수명·역할 재확인·/revoke) · CIMD 허용 목록 · D11 이벤트. **통합 테스트 41건(진짜 Postgres+Redis)** · **변이 20/20**(처음 10/11 — 동시 갱신 테스트가 풀이 비어 줄을 섰다, 풀을 데워 해결 · 이후 엣지 보강 11건·변이 9개: 개별 만료·resource 불일치·교환 전 역할 하향·데모 전환·CIMD 크기·만료 캐시·남의 access 폐기·빈 redirect·resource 생략) · 단위 205건 · 빈 pgvector DB 에 마이그레이션 11건 적용 + 엔티티 스키마와 차이 0 · 그 DB 로 backend-e2e 115/115 · 실서버에서 비밀번호 변경 → OAuth refresh 폐기 확인 | 노트 `docs/learning/oauth/02-storage-and-tokens.md`. 계획에 없던 결정: MCP refresh 도 유예 10초 · 다른 클라이언트의 refresh → 가족 폐기 · D11 은 await 하는 이벤트. **배포 순서 변경: 마이그레이션 먼저**(§5 5단계) — 표 없이 새 코드가 뜨면 비밀번호 변경 500. 로컬 개발 DB 는 SearchFoundation 미적용이라 이 브랜치로 띄우면 같은 500 |
| 3 동의 화면·API | 2026-12-01 | 로컬 완료(미배포). SDK 라우터 mount(플래그 `MCP_OAUTH_ENABLED`, 전역 CORS 앞) · 동의 API `GET /v1/oauth/requests/:id`·`POST …/decision` · Next `/oauth/consent`(확인된 출처 vs 자칭 이름 · 이동 직전 루프백 재확인) · §8 후보 2개 해결(로그인 뒤 이동 경로 탭·개행 · BFF 로그인 CSRF). **브라우저로 끝까지 16/16**(axe 위반 0) · 동의 API 경계 e2e 6건(CI, 플래그 없이) · 플래그 켠 서버로 backend-e2e 121/121 · 프론트 292건·eslint 에러 0 | 노트 `docs/learning/oauth/03-consent.md`. D9 다듬음: 조회=로그인 · 허용=관리자·비데모 · 거절=누구나. **커밋 전 결함 2건**: 문자열 "false" 가 전역 enableImplicitConversion 으로 **허용** 처리(DTO @Transform 로 원래 값 검사) · 동의의 감사 IP unknown(컨트롤러가 요청 문맥 실음). §8 후보 추가: 본문 boolean 13곳 같은 변환 |
| 4 MCP 전환·보안 경계 | 2026-12-01 | 로컬 완료(미배포). `McpAuthGuard`(플래그 켜짐=OAuth 토큰만·DB 역할 재확인·401/403 + WWW-Authenticate, 꺼짐=웹 토큰) · e2e `security/mcp-oauth` 25건(전체 흐름 + 비루프백·PKCE·남의 code·code 재사용·refresh 재사용·웹 토큰→MCP 401·MCP 토큰→웹 401·aud/typ/만료/iss/scope 변조·비번 변경·관리자 박탈 즉시·배치/GET) · 역할 경계는 서버 상태로 MCP 기대값(401/403) · CI security-e2e 에 OAuth 켬. CI 조건 재현: backend-e2e 17 스위트 146/146 · 꺼진 서버 보안 88/88(인가 서버 엔드포인트 404) · 가드 변이 4/4 · **엣지 보강 10건**(authorize 리다이렉트 전/후 오류·루프백 포트·/token·/register 형식·alg=none·서명 변조·access 폐기·옛 access 만료까지 유효(의도)·데모 전환) | 노트 `docs/learning/oauth/04-resource-server.md`. **푸시 전 발견**: MCP @Throttle 30/분이 전역 THROTTLE_LIMIT 보다 우선 → CI security-e2e 429 였을 것 → `MCP_THROTTLE_LIMIT`(기본 30) · SDK 제한 배수 `MCP_OAUTH_RATE_LIMIT_SCALE`. **실제 구현으로 Claude Code 로컬 연결(2026-12-01 22:48~23:10)**: CIMD(client_id=claude.ai 문서, /register 없음) → 로그인 → 동의 허용 → 같은 초 토큰 교환 → 도구 호출 → access 만료 7분 뒤 질문에 refresh 회전만으로 응답(브라우저 없음) · 감사 로그에 허용=브라우저 UA, 교환·갱신=Claude Code UA · 가족 2행(사용 1, 폐기 0) — §0 시연 기준을 로컬에서 충족. 운영 이미지 A/B 는 5단계로 이동. **SDK 규격 미준수**: 형식 오류(PKCE 누락·plain·response_type=token)의 오류 리다이렉트에 state 가 빠짐(code 는 안 나감) — 고치지 않고 테스트에 고정(노트 04 §7) |
| 5 배포·연결 | 2026-12-02 | **운영 켬·연결 성공**. 이미지 `26e5372`(digest `30a3ed70…`) A/B: 새 이미지의 migrate 11건 · A 옛 `7f4ad87` 134/146(새 스펙 11 + D-13) · **B1 새·off 145/146 · B2 새·on 145/146 · B3 비밀키 같음/없음 → 즉시 부팅 실패**(D-13 = A/B 에 PortOne 웹훅 키가 없어 운영 모드 503, 무관). EC2: `.env` 백업 → 이미지 두 줄 교체 → **마이그레이션 먼저**(McpOAuth 1건) → off 교체(00:18 KST, health `26e5372`, OAuth 엔드포인트 404, headersHelper `shop-prod` 10월 10건 정상) → OAuth env 3줄(비밀키는 서버에서 `openssl rand -hex 32`, 화면 미출력) → 켬(00:22, 메타데이터·401 헤더·CIMD /authorize 302·/token CORS 확인) → 사용자가 `shop-prod` 제거 · `shop` 등록 · Authenticate → 00:28:34 동의(브라우저)·토큰 교환(Claude Code) 같은 초, CIMD(`/register` 없음) → 00:28:52 `get_order_stats`(10월 10건) → **00:45:24 access 만료 뒤 refresh 로 `get_sales_summary`(341,600원), 브라우저 없음** · 가족 2행(사용 1, 폐기 0) | §0 시연 기준 운영 충족(Inspector 제외). 허용 감사 로그의 IP 는 Vercel 프록시 주소(4b 과제). 운영 감사 로그 조회는 SQL 을 stdin 으로 넘긴다(인라인 따옴표가 깨진다). 롤백 = `MCP_OAUTH_ENABLED` 줄 삭제 + up -d + nginx reload + headersHelper 재등록 |
| 6 문서·학습 | 2026-12-02 | 학습 노트 묶음 `docs/learning/oauth/README.md` · `ex-security-api-boundary.md`(§6 분모 97·라우트 112 · §8 재사용 감지 ✅ · 브라우저 경계 2/3 ✅ · 새 후보 본문 boolean 암묵 변환 · §9 MCP 행 OAuth) · `ex-mcp-practice.md`(상태·D5·§7·§9 운영·OAuth 전환) · `CLAUDE.md`(§5·§8·§9) · `backend/CLAUDE.md`(인증·전역 함정) | docs/etc(포트폴리오 문서) 숫자 갱신은 사용자 결정 — 이 트랙에서 손대지 않았다 |
