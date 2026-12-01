# 04. 리소스 서버 — MCP 라우트가 OAuth 토큰만 받게 하고, 전체 흐름을 CI 에 고정하기

> MCP OAuth 학습 트랙 4단계(`docs/roadmap/ex-mcp-oauth.md` §5). 2026-12-01.
> 지금까지는 **인가 서버**(토큰을 주는 쪽)를 만들었다. 이번엔 **리소스 서버**(토큰을 받는 쪽) — MCP 라우트의 가드를 바꾸고,
> "클라이언트가 처음 401 을 받는 순간부터 폐기까지"를 e2e 로 CI 에 묶었다.

## 1. 한 장 요약

| 만든 것 | 위치 |
|---|---|
| MCP 가드(D10) — 플래그 켜지면 OAuth 토큰만, 꺼지면 웹 토큰(롤백 경로) | `backend/src/oauth/mcp-auth.guard.ts` ← `mcp.controller.ts` |
| 전체 흐름·거절 e2e(25건 = 처음 15 + 엣지 보강 10) | `backend-e2e/src/security/mcp-oauth.e2e.spec.ts` |
| 역할 경계 e2e — 서버 상태에 따라 MCP 3라우트 기대값(켜짐 401 / 꺼짐 403) | `role-boundary.e2e.spec.ts` |
| CI security-e2e 에 OAuth 켜기 | `.github/workflows/ci.yml` |
| 제한값 env 2개(운영 기본값 그대로, CI 만 높임) | `MCP_OAUTH_RATE_LIMIT_SCALE`(SDK 엔드포인트) · `MCP_THROTTLE_LIMIT`(MCP 분당 30회) |

| 확인 | 결과 |
|---|---|
| CI 와 같은 env·빈 pgvector DB 로 backend-e2e 전체 | 17 스위트 **146건**(엣지 보강 후) |
| mcp-oauth + 역할 경계 연속 | 엣지 보강 전 24/24 × 3 · 후 34/34 × 2 |
| 플래그 끈 서버 | 보안 88/88(역할 경계 403 · 인가 서버 엔드포인트 전부 404 · 나머지 건너뜀) · `E2E_EXPECT_MCP_OAUTH=true` 면 명확히 실패 |
| 가드 단위 7건 + 변이 4/4 | 플래그 무시 · scope 검사 제거 · DB 대신 토큰의 역할 · 헤더 누락 — 전부 검출 |
| **CI 에서 터졌을 문제 1건(푸시 전 발견)** | §4 — MCP 분당 30회가 전역 THROTTLE_LIMIT 보다 우선해 security-e2e 가 429 |
| **SDK 규격 미준수 1건(엣지 보강에서 발견)** | §7 — 형식 오류(PKCE 누락 등)의 오류 응답에 state 가 빠진다. 막히긴 한다 — 고치지 않고 현재 동작을 고정 |

## 2. 리소스 서버의 검증 순서

```
Authorization: Bearer <token>
  ① 서명 — MCP 전용 키(웹 JWT 키와 다르다, D5)           ┐
  ② 헤더 typ = at+jwt(RFC 9068)                           │
  ③ iss = 우리 인가 서버                                   │ provider.verifyAccessToken
  ④ aud = 이 MCP 주소(RFC 8707)                           │ (2단계)
  ⑤ 만료                                                   │
  ⑥ jti 블랙리스트(/revoke) · 세션 일괄 폐기 기준 시각(D11)  ┘
  ⑦ scope 에 mcp:read                                       → 없으면 403 insufficient_scope
  ⑧ 사용자를 DB 에서 다시 읽어 req.user                       → RolesGuard(관리자) · DemoAccountGuard(데모)
```
⑧이 이번 단계의 설계 포인트다. 토큰에는 발급 때의 역할이 실려 있지만, 가드는 **지금의 역할**로 판정한다.
관리자에서 내려가면 access(15분)가 남아 있어도 다음 요청부터 403 이다(e2e "관리자에서 내려가면 … 즉시 403").
비용은 요청마다 DB 조회 1번 — MCP 는 사람이 질문할 때만 오므로 문제없다.

실패 응답은 SDK `requireBearerAuth` 와 같은 모양으로 맞췄다:
```
401 WWW-Authenticate: Bearer error="invalid_token", error_description="…", scope="mcp:read",
                      resource_metadata="https://…/.well-known/oauth-protected-resource/v1/admin/mcp"
```
클라이언트는 이 헤더의 `resource_metadata` 로 OAuth 탐색을 시작한다(1단계 실측). 그래서 **웹 토큰으로 MCP 를 부르면 403 이 아니라 401** 이다 —
"권한이 없다"가 아니라 "이 토큰은 여기서 쓰는 종류가 아니니 OAuth 로 받아 와라"는 신호.

## 3. 스스로 답해 볼 질문 — "`aud` 를 빼먹으면 어떤 토큰이 통과하나?"

e2e 의 "변조 토큰" 테스트가 답이다. 우리 키로 서명했지만 `aud` 가 다른 리소스(`/v1/admin/other`)인 토큰을 보냈다 → 401.
`aud` 검사가 없다면 **같은 인가 서버가 다른 리소스용으로 발급한 토큰**이 이 MCP 에서 통과한다. 지금은 리소스가 하나지만,
인가 서버가 리소스 서버 여럿에 토큰을 주는 구조(현업의 보통 모습)에서는 "A 서비스용 토큰으로 B 서비스를 부르는" 혼동 대리인(confused deputy) 공격이 된다.
그래서 스펙은 클라이언트에게 `resource` 를 **매번** 보내라고(MUST), 서버에게 audience 를 **반드시** 확인하라고(MUST) 한다.

같은 테스트가 나머지도 한 번에 보인다: `typ=JWT`(다른 종류의 JWT) 401 · 만료 401 · `iss` 다름 401 · scope 없음 403.
**기준선도 같이 단언했다** — 변조 없는 위조 토큰(같은 키)은 200. 이게 없으면 "위조 토큰이라서 다 401"인지 "그 항목 때문에 401"인지 구분이 안 된다.

## 4. 푸시 전에 잡은 것 — 데코레이터의 제한값은 전역 설정보다 우선한다

mcp-oauth + 역할 경계를 연속으로 돌리자 두 번째부터 MCP 호출이 전부 **429**.
MCP 컨트롤러의 `@Throttle({ limit: 30 })`(분당 30회, 데모 계정 남용 방지)이 CI 가 높여 둔 전역 `THROTTLE_LIMIT=10000` 보다 **우선**한다.
CI 는 한 번만 돌지만 역할 경계(MCP 라우트 12회) + mcp-oauth(약 20회)가 1분 안에 같은 IP(localhost)로 나가 30회를 넘는다 → **CI 에서 실패했을 것**.
→ `limit: () => Number(process.env.MCP_THROTTLE_LIMIT) || 30` — throttler 6 의 함수형 limit 로 요청 시점에 읽는다. 운영 기본값은 그대로 30.
SDK 엔드포인트의 레이트리밋(등록 20회/시간 등)도 같은 이유로 `MCP_OAUTH_RATE_LIMIT_SCALE` 배수를 뒀다.

## 5. 한 스펙, 두 설정 — 꺼진 서버에서도 맞게

- **역할 경계**: 보호 리소스 메타데이터가 있으면(=OAuth 켜짐) MCP 3라우트 기대값만 401 로 바꾼다. 나머지 라우트는 그대로 403.
- **mcp-oauth**: 꺼진 서버에서는 건너뛴다 — 로컬 기본 설정(`yarn nx serve backend`)에서 빨간불이 나지 않게.
  대신 CI 는 `E2E_EXPECT_MCP_OAUTH=true` 라 꺼진 서버면 **실패**한다. "설정 실수로 전부 건너뛰고 초록"이 가장 위험한 실패 모드라서.

## 6. 엣지 보강 — 2단계에서 "엔드포인트를 열어야 볼 수 있다"며 미룬 HTTP 수준

`mcp-oauth` e2e 에 10건을 더했다(켜진 서버 9 · 꺼진 서버 1). 대부분 SDK 의 몫이지만 **우리가 그 SDK 를 붙인 결과**가 맞는지는 우리가 확인해야 한다.

| 묶음 | 확인한 것 |
|---|---|
| `/authorize` 리다이렉트 **전** 오류 | 모르는 client · 등록 안 된 redirect(공격자 주소) · localhost↔127.0.0.1 바꿔치기 · 경로 다름 → **400, Location 없음**(열린 리다이렉트가 아니다) |
| 루프백 포트 | 등록 `:51001` → 요청 `:51999` 는 302(RFC 8252) |
| `/authorize` 리다이렉트 **후** 오류 | 잘못된 scope → `invalid_scope` · 다른 resource → `invalid_target`, **state 유지**, code 없음 |
| SDK 형식 오류 | PKCE 누락 · `plain` · `response_type=token` → `invalid_request`, code 없음 — **state 는 빠진다**(§7) |
| `/token` 형식 | `password`·`client_credentials` → `unsupported_grant_type` · 모르는 client → `invalid_client` · verifier 누락 → `invalid_request` · GET 405 |
| `/register` 형식 | redirect 누락 · fragment · `javascript:` → 400 |
| 고전적인 JWT 공격 | `alg: none`(서명 없음) · 서명 한 글자 변조 → 401 |
| 폐기 | `/revoke` 한 access → 즉시 401, 같은 가족의 새 access 는 200 |
| 의도된 성질 | refresh 뒤에도 **옛 access 는 만료까지 200** — 무상태 JWT 의 대가, 죽이려면 `/revoke`. 결함이 아니라 설계라서 단언으로 **명시**했다 |
| 데모 전환 | 발급 뒤 데모 계정이 되면 MCP 403(DB 의 지금 값) |
| 꺼진 서버 | `/authorize`·`/token`·`/register`·메타데이터 전부 404 — 플래그 off 로 먼저 배포하는 5단계의 전제 |

## 7. SDK 의 규격 미준수 하나 — 형식 오류에서 `state` 가 빠진다

| 오류 | 막히나(code 없음) | `state` 반환 |
|---|---|---|
| PKCE 누락 · `plain` · `response_type=token`(SDK 의 zod 형식 검사) | ✅ | ❌ 빠짐 |
| 잘못된 scope · 다른 resource(우리 provider 가 던짐) | ✅ | ✅ |

원인: SDK 1.32.2 `handlers/authorize.js` 는 형식 검사를 **통과한 뒤에** `state = parseResult.data.state` 를 채운다. 검사에서 떨어지면 `state` 가 아직 undefined 라 오류 리다이렉트에 실리지 않는다.
RFC 6749 §4.1.2.1 은 요청에 state 가 있었다면 오류 응답에도 넣으라고 한다(REQUIRED).
- **보안 성질은 지켜진다** — PKCE 없는 흐름에서 code 는 절대 나가지 않는다. 빠지는 것은 "이 오류가 어느 요청의 것인지" 짝 맞추기뿐.
- Claude Code 는 항상 S256 PKCE 를 보내 이 경로를 타지 않는다(1단계 실측).
- **고치지 않고 현재 동작을 테스트에 고정했다.** SDK 흐름을 감싸 고칠 수도 있지만(리다이렉트를 가로채 state 를 덧붙이는 래퍼) SDK 를 올릴 때마다 맞춰야 한다.
  SDK 가 고쳐지면 이 단언이 빨간불로 알려 준다 — 그때 기대값을 state 유지로 바꾼다.

## 8. 계획에서 바꾼 것

- **운영 이미지 A/B(옛/새 이미지 같은 env)는 5단계로 옮겼다.** 이미지 빌드가 필요한 배포 확인이고, 5단계의 배포 순서(마이그레이션 먼저 → 플래그 off 배포 → 켜기)와 같이 해야 의미가 있다.
- `ex-mcp-practice` 의 엣지 점검 스크립트(세션 스크래치라 남아 있지 않다) 대신, 같은 항목(배치 400 · GET 405)을 OAuth 토큰으로 e2e 에 넣었다.

## 9. 실제 구현으로 Claude Code 연결(로컬, 2026-12-01)

1단계는 스파이크 코드(자동 허용·메모리)로 확인했다. 운영 전에 **진짜 경로**(CIMD 허용 목록 → 로그인 → 동의 화면 → DB 저장 → JWT access → 가족 회전)로 한 번 더 걸었다.

| 시각 | 무엇이 | 누가(UA) |
|---|---|---|
| 22:48:35 | 쇼핑몰 로그인 | 브라우저 |
| 22:48:48 | 동의 → 인가 코드(`OAUTH_CODE_ISSUED`, client = `https://claude.ai/oauth/claude-code-client-metadata`) | 브라우저(허용 클릭) |
| 22:48:48 | 같은 초에 토큰 교환(`OAUTH_TOKEN_ISSUED`) | Claude Code(Bun) |
| 22:49:46 | MCP `get_order_stats` — 서버 로그 `client=https://claude.ai/…` | Claude Code |
| 23:10:35 | access 만료(23:03:48) 7분 뒤 질문 → refresh 회전(`OAUTH_TOKEN_REFRESH`) → 도구 호출, 브라우저 없음 | Claude Code |

- `/register` 가 한 번도 불리지 않았다 — 메타데이터가 CIMD 를 광고하니 Claude Code 는 claude.ai 문서 주소를 client_id 로 썼다(1단계 실측과 같다).
- refresh 가족 2행(사용 1 · 폐기 0) — 재사용 감지 오탐 없음.
- §0 의 시연 기준("15분이 지나도 다시 로그인하지 않고 계속 동작")을 로컬에서 충족. 남은 것은 운영(5단계).
