# 01. 걷는 해골 — Claude Code 가 실제로 하는 OAuth 를 끝까지 한 번 관통하기

> MCP OAuth 학습 트랙 1단계(`docs/roadmap/ex-mcp-oauth.md` §5). 2026-12-01.
> 브랜치 `spike/mcp-oauth-skeleton`(머지하지 않음 — 스파이크 코드와 `scripts/mcp-oauth/` 스크립트는 그 브랜치에만 있다). 메모리 저장소 + **자동 허용**(로그인·동의 없음) provider 로
> SDK `mcpAuthRouter` 를 붙이고, Claude Code·MCP SDK 클라이언트·curl 세 가지로 끝까지 걸어 봤다.
> 목적은 기능이 아니라 **실측** — 2~4단계 설계를 문서·기억이 아니라 관찰한 값으로 정한다.

## 1. 한 장 요약 — 무엇이 확인됐나

| 확인할 것(계획 §5 1단계) | 결과 |
|---|---|
| Claude Code 가 붙나 | ✅ `/mcp` Authenticate → 브라우저 잠깐 → 도구 호출. 5분 뒤·13분 뒤 재질문도 브라우저 없이 |
| ① 등록 본문 · `resource` · 콜백 · 프로토콜 버전 | 아래 §3 표 |
| ② 등록 방식 — DCR 인가 CIMD 인가 | **둘 다 된다. CIMD 를 광고하면 Claude Code 는 CIMD 를 쓴다**(`/register` 를 부르지 않음) |
| ③ SDK 라우터(express 5.3.0 사본)가 Nest(express 5.2.1)에 붙나 | ✅ 문제없음 — 단 **전역 CORS 보다 앞에** 붙여야 브라우저 클라이언트가 산다(§4-3) |
| ④ SDK 레이트리밋이 손님 IP 로 세나 | ✅ `TRUST_PROXY_HOPS=1`(운영 설정)에서 `X-Forwarded-For` 마지막 값으로 센다. 위조한 앞쪽 값은 무시 |
| ⑤ 두 번째 클라이언트 | ✅ **MCP 공식 SDK 클라이언트**(우리 코드를 모르는 표준 구현) — 등록·인가·도구·만료 뒤 조용한 갱신. MCP Inspector 화면은 미확인(§7) |

## 2. 개념 — 등장인물과 흐름

OAuth 에는 넷이 나온다. 우리 시스템에 대입하면:

| OAuth 이름 | 우리 시스템 | 하는 일 |
|---|---|---|
| resource owner(자원 주인) | 관리자(사람) | "이 앱이 내 권한으로 조회해도 된다"고 허락한다 |
| client(클라이언트) | Claude Code | 사람 대신 API 를 부른다. **비밀을 숨길 수 없는 앱**(public client) |
| authorization server(인가 서버, AS) | 우리 Nest 백엔드의 `/authorize`·`/token` | 허락을 받고 토큰을 발급한다 |
| resource server(리소스 서버, RS) | 우리 Nest 백엔드의 `/v1/admin/mcp` | 토큰을 확인하고 도구를 실행한다 |

우리는 AS 와 RS 가 같은 서버다(D1). 웹 로그인과 비교하면 — 웹은 "사람이 비밀번호로 **자기**에게 토큰을 받는" 것이고,
OAuth 는 "사람이 허락해서 **남(클라이언트)**에게 토큰을 주는" 것이다. 그래서 "누구에게 줬는가(client_id)"와 "어디에 쓰라고 줬는가(resource)"가 새로 생긴다.

### 흐름 — 실제 Claude Code 로그 순서 그대로

```
Claude Code                          우리 백엔드
① POST /v1/admin/mcp (토큰 없음) ──▶ 401 + WWW-Authenticate: Bearer … resource_metadata="…/.well-known/oauth-protected-resource/v1/admin/mcp"
② GET 그 주소(보호 리소스 메타데이터) ─▶ { resource, authorization_servers: ["http://localhost:4000/"] }
③ GET /.well-known/oauth-authorization-server ─▶ { authorize·token·register 주소, S256, client_id_metadata_document_supported? }
④ (DCR) POST /register ─────────────▶ client_id 발급        또는  (CIMD) 등록 없이 client_id = 자기 메타데이터 문서 URL
⑤ 브라우저: GET /authorize?client_id&redirect_uri=http://localhost:46081/callback&code_challenge&state&scope&resource
                                   ─▶ (지금은 자동 허용) 302 → http://localhost:46081/callback?code&state
⑥ POST /token (code + code_verifier + redirect_uri + resource) ─▶ access + refresh
⑦ POST /v1/admin/mcp (Bearer) ───────▶ 도구 실행
⑧ 만료가 가까우면 POST /token (grant_type=refresh_token) ─▶ 새 쌍(회전)
```

## 3. Claude Code 실측 (2.1.332, VS Code 확장)

| 항목 | 관찰 | 설계에 주는 뜻 |
|---|---|---|
| 탐색 | 401 의 `resource_metadata` → PRM → AS 메타데이터. 스펙 순서 그대로 | 401 에 `WWW-Authenticate` 를 꼭 실어야 한다(D10) |
| 등록(DCR) | `{"redirect_uris":["http://localhost:46081/callback"],"token_endpoint_auth_method":"none","grant_types":["authorization_code","refresh_token"],"response_types":["code"],"client_name":"Claude Code (shop-oauth-spike)","scope":"mcp:read"}` | public client(비밀 없음). 이름은 **자칭**이다 — 동의 화면에서 믿으면 안 된다 |
| 등록(CIMD) | client_id = `https://claude.ai/oauth/claude-code-client-metadata`. 문서의 redirect 는 **포트 없는** `http://localhost/callback` · `http://127.0.0.1/callback` | 신원이 **도메인으로 확인되는** client_id. 대신 서버가 남의 URL 을 가져와야 한다(SSRF 주의) |
| 콜백 | `localhost`(127.0.0.1 아님) + 매번 다른 포트(46081, 43912) | RFC 8252 의 루프백 포트 완화가 필수. 호스트는 정확히 일치해야 한다 |
| `/authorize` | `state`(43자) · `resource` · `scope=mcp:read` · S256 모두 보냄 | — |
| `resource` | `/authorize` · `/token` · **refresh 까지** 매번 | audience 결속(D5 `aud`)에 그대로 쓸 수 있다 |
| `MCP-Protocol-Version` | 처음 `2026-07-28` → 서버(SDK 최대 2025-11-25)가 400 → 헤더 없이 다시 initialize → 이후 `2025-11-25` | 정상적인 버전 협상. 로그의 400 한 줄은 오류가 아니다 |
| 실행 주체 | MCP 요청 UA `claude-code/…`, OAuth 요청 UA `Bun/1.4.6` | 로그를 볼 때 둘을 같은 클라이언트로 묶어 읽는다 |
| 갱신 시점 | access 120초: **요청마다** 갱신 / access 900초: 10초 뒤 질문은 그대로, **남은 수명 111초**일 때 요청 직전에 갱신 | "만료까지 일정 시간(120~890초 사이, 흔히 5분) 미만이면 미리 갱신". 15분 토큰이면 계속 써도 약 10분마다 1번 → refresh 행·레이트리밋(50회/15분) 모두 여유 |
| 회전 | 같은 1초 안의 갱신 5번도 매번 최신 토큰으로, 순서대로 | 재사용 감지의 오탐 원인(동시 갱신)이 Claude Code 에는 없다 |
| 서버가 상태를 잃으면 | 재시작으로 메모리가 비자: refresh 400(`invalid_client`) → 재탐색 → **스스로 재등록·브라우저를 열지 않고** "다시 로그인 필요"로 멈춤 | 등록·refresh 는 DB 에(D8). "미사용 클라이언트 정리"는 살아 있는 refresh 가족이 없는 것만 |

## 4. SDK 가 해 주는 것 / 우리가 해야 하는 것

### 4-1. SDK(`mcpAuthRouter`)가 해 주는 것
메타데이터 두 종 · 요청 형식 검증 · **PKCE S256 대조**(`/token` 에서 `challengeForAuthorizationCode` 로 challenge 를 받아 verifier 와 비교) · 루프백 포트 완화 · `/register` 의 client_id 생성 · 엔드포인트별 레이트리밋(인가 100/15분, 토큰 50/15분, 등록 20/시간 — 프로세스 메모리).

### 4-2. SDK 가 **안** 해 주는 것 — provider 몫 (2단계 단위 테스트 목록이 된다)
- 코드를 받은 클라이언트가 지금 바꾸러 온 클라이언트와 같은가
- `/token` 의 `redirect_uri` 가 `/authorize` 때와 같은가
- 코드는 1회용인가, 만료됐는가
- `resource`(audience)가 우리 MCP 서버인가 — 발급 때도, 검증 때도
- 등록 redirect 를 루프백으로 제한(D6) — **CIMD 문서에도** 걸어야 한다(아무나 자기 https 주소에 악성 redirect 를 담은 문서를 올릴 수 있다)
- refresh 회전·재사용 감지(0단계에서 웹으로 익힌 것)

SDK 데모 provider(`examples/server/demoInMemoryOAuthProvider.js`)도 redirect_uri 일치는 확인하지 않는다 — "데모"라고 적혀 있는 코드를 그대로 가져오면 빠지는 부분이다.

### 4-3. 붙이는 위치 — 전역 CORS 보다 앞
처음엔 `/uploads` 처럼 Nest 설정 뒤에 붙였더니, 브라우저 출처(`Origin: http://localhost:6274`)로 오는 **메타데이터·`/register`·`/token` 이 전부 500** 이었다.
Nest 의 `enableCors` 가 등록 순서상 먼저 돌아 `CORS_ORIGINS` 밖 출처를 에러로 끊기 때문이다(CLAUDE.md §9 의 "쓰기만 500"과 같은 원인).
SDK 는 이 엔드포인트들에 스스로 `cors()`(모든 출처)를 건다 — 쿠키를 안 쓰고 PKCE 로 보호되는 public client 용이라 그래도 된다.
→ `NestFactory.create` 직후, `enableCors` 보다 먼저 붙이니 204 + `Access-Control-Allow-Origin: *`. 웹 API 는 종전대로 막힌다.
Claude Code 는 브라우저가 아니라(Bun) 영향이 없었지만, 브라우저 기반 MCP 클라이언트는 이것 때문에 못 붙는다.

## 5. PKCE 를 손으로 — `scripts/mcp-oauth/pkce-by-hand.sh`

```
1. code_verifier = 랜덤 32바이트(43자)          ← 클라이언트만 안다
   code_challenge = BASE64URL(SHA256(verifier))  ← /authorize 에 이것만 보낸다
2. /authorize → 302 Location: …/callback?code=…&state=…   (state 는 보낸 값 그대로 돌아온다)
3a. /token + 틀린 verifier → invalid_grant "code_verifier does not match the challenge"
3b. /token + 맞는 verifier → access + refresh
3c. 같은 code 다시 → invalid_grant (1회용)
4. MCP tools/list (Bearer) → 도구 6개
5. refresh → 새 쌍 / 5'. 회전된 옛 refresh → invalid_grant
```

3a 가 PKCE 의 존재 이유다. code 는 브라우저 주소창·리다이렉트를 거쳐 **새기 쉬운** 값이다(같은 PC 의 다른 프로그램, 로그, 브라우저 기록).
public client 는 숨길 비밀(client_secret)이 없으니 code 만 있으면 누구나 바꿀 수 있었을 것이다 — PKCE 는 "이 흐름을 **시작한** 쪽만 아는 값"을 code 에 묶는다.
덤: 틀린 verifier 로 한 번 실패해도 code 는 소모되지 않았다(SDK 가 교환 전에 대조한다). 256비트 verifier 를 추측할 수는 없으니 문제없다.

**`state` 가 없어도 되나?** MCP SDK 클라이언트는 `state` 를 **보내지 않았다**(Claude Code 는 보냄). OAuth 2.1 은 PKCE 가 CSRF 방지 역할까지 하므로 `state` 를 필수로 두지 않는다 →
서버(동의 API 포함, 3단계)는 `state` 를 **요구하면 안 되고**, 받으면 그대로 돌려주기만 한다(D9).

## 6. 설계에 반영할 것 (2단계 이후)

1. **클라이언트 등록 = DCR(루프백만) + CIMD(허용 목록)** — 2026-12-01 결정(D6). 근거는 §3·§8-3.
2. 붙이는 위치: `enableCors` 보다 앞(§4-3). D2 의 "`/uploads` 와 같은 방식"을 고친다.
3. `issuer` 는 `URL.href` 라 끝에 `/` 가 붙는다(`http://localhost:4000/`) — 운영 issuer 문자열을 정할 때 이 형태로 고정(토큰 `iss` 와 정확히 같아야 한다).
4. 4-2 목록을 2단계 단위 테스트로.
5. 401 응답 형식은 스파이크 가드(`oauth-spike/mcp-auth.guard.ts`)와 같게 — Claude Code·SDK 클라이언트가 둘 다 이걸로 탐색을 시작했다.

## 7. 못 한 것

- **MCP Inspector 화면 확인** — Inspector 를 npx 로 내려받아 띄우는 동작이 이 세션의 권한 검사에서 거부됐다. 브라우저 기반 클라이언트가 막힐 지점(CORS)은 curl 로 재현하고 고쳤다(§4-3). 화면 확인은 사용자가 직접 하거나 4단계 e2e 에서.
- Claude Code 의 갱신 기준 시간 정확한 값(120~890초 사이까지만 좁혔다).

## 8. 스스로 답해 볼 질문 (답)

1. **PKCE 가 없으면 무엇이 뚫리나?** — 인가 코드 가로채기. code 가 새면(같은 PC 의 다른 프로그램이 콜백을 먼저 받거나, 로그·기록에 남거나) 비밀이 없는 public client 의 code 는 누구나 토큰으로 바꿀 수 있다. PKCE 는 시작한 쪽만 아는 verifier 를 요구한다(§5 3a).
2. **루프백은 왜 포트를 무시해도 안전한가?** — `127.0.0.1`·`localhost` 는 **브라우저가 도는 바로 그 PC** 다. 어떤 포트든 code 는 동의한 사람의 PC 밖으로 나가지 않는다. 네이티브 앱은 고정 포트를 확보할 수 없어 OS 가 빈 포트를 준다(실측 46081, 43912). 같은 PC 의 악성 프로그램이 포트를 먼저 잡는 경우는 PKCE 가 막는다(verifier 가 없다). 단 **호스트는** 정확히 맞아야 한다(localhost ↔ 127.0.0.1 교차 불가).
3. **(추가) 클라이언트 이름을 왜 믿으면 안 되나?** — DCR 본문의 `client_name` 은 등록하는 쪽이 마음대로 적는다. 공격자도 "Claude Code"라고 등록할 수 있다. CIMD 는 client_id 가 `https://claude.ai/…` 이라 그 도메인이 문서를 내줬다는 것까지는 확인된다 — 이것이 CIMD 의 장점이다.
