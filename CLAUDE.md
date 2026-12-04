# 쇼핑몰 모노레포 — 프로젝트 컨텍스트

> 매 세션 주입되는 지속 컨텍스트 — **규칙·위치·함정만** 적는다. 경과·수치·커밋/PR·날짜 서사는 여기 쓰지 않는다
> (완료 기록 → `docs/roadmap/` 해당 문서, 운영 앱 → `docs/learning/ops-companion/`).
> 영역별 규칙은 하위 `CLAUDE.md`(`backend/` · `frontend/` · `ops-companion/` · `docs/etc/data-flow/`(gitignore — 로컬 전용)) — 그 폴더 파일을 **Read/Edit/Write 도구로** 다룰 때만 자동 로드된다.
> 그래서 **소스 파일 내용은 Bash `cat`/`head`/`sed` 가 아니라 Read 도구로 읽는다**(Bash 로 읽으면 하위 규칙이 붙지 않는다). 검색(Grep/Glob)은 그대로 써도 된다.

## 1. 개요 / 스택
- 풀스택 쇼핑몰 모노레포(포트폴리오/실서비스). **Nx 21 + Yarn(berry)**, 공용 타입 `@shopping-mall/shared`.
- 백엔드 NestJS 11 + TypeORM + PostgreSQL 18 + Redis · 프론트 Next.js(App Router, React 19) + TanStack Query + axios + ECharts · 운영 앱 Expo SDK 57(RN).
- 배포: 프론트 **Vercel**(`https://shop.ansmoon.dev` — 옛 `shopping-mall-frontend-dusky.vercel.app` 도 유지, 지우지 말 것. 프론트 도메인을 더하면 백엔드 `CORS_ORIGINS` 에도 더해야 쓰기가 산다), 백엔드 **AWS EC2** Docker Compose(postgres+redis+backend+nginx+certbot). 공개 진입점 `https://api.ansmoon.dev`(nginx 443 → backend 4000 내부 전용). 브라우저는 Vercel rewrites(`/api/*`) same-origin 프록시, RN 앱은 nginx 직접. 상세 `docs/roadmap/03-infra-nginx.md`(+runbook).
- 관측성: Sentry(프론트/백/앱, DSN 없으면 no-op) + Slack 2종(CI→`#deployments`, Claude 훅→`#claude-hooks`). Sentry→Slack 통합은 없다(Team 플랜 전용) — 장애 알림 통로는 RN 운영 앱 푸시뿐. 상세 `docs/roadmap/ex-observability-map.md`.

## 2. 구조 / 명령
- `backend/` · `frontend/` · `shared/`(빌드 후 `dist/` 소비 — 타입 변경 시 소비 전 `nx build shared`) · `backend-e2e/` · `ops-companion/`(워크스페이스엔 있지만 **Nx 타깃 아님** — `cd ops-companion && yarn start`) · `nginx/` · `docs/`.
- 가능하면 Nx 로: `yarn nx serve backend` · `yarn nx dev frontend` · `yarn nx build <project>` · `yarn nx affected`.
- compose: `docker-compose.local.yaml`(postgres/redis 만 — 로컬 개발) · `docker-compose.yaml`(backend 로컬 빌드) · `docker-compose.prod.yaml`(운영). ⚠ `Makefile` 의 dev 타깃은 없는 `docker-compose.dev.yaml`·frontend 서비스를 참조한다(낡음).

## 3. 백엔드 → 상세 `backend/CLAUDE.md`
모듈러 모놀리식(기능 폴더 = Nest 모듈), 글로벌 prefix `/v1`, 포트 4000. 역할 `buyer | seller | admin`. DB 스키마는 **TypeORM 마이그레이션으로만**(synchronize off).

## 4. 프론트 → 상세 `frontend/CLAUDE.md`
App Router 라우트 그룹 `(auth)` · `(main)`(상점·구매·`/my/*`) · `(seller)`(`/seller/*`) · `(admin)`(`/admin/*`) — 뒤의 둘은 쇼핑몰 헤더 없이 공용 콘솔 셸(`components/console/`). HTTP 는 `publicClient`/`authClient`, 데이터는 TanStack Query.

## 5. 현재 구현 상태
> 한 줄 + 상세 문서 링크 형식만. 새 완료 항목도 이 형식으로 추가하고 경위는 링크된 문서에 쓴다.

**실구현**
- 구매자 커머스: 회원/인증 → 카테고리/상품/검색 → 장바구니 → 주문 → PortOne 결제(+웹훅) → 주문조회/취소/구매확정 → 리뷰(+AI 리뷰 요약).
- 구매자 마이페이지·찜·문의: `/my` 셸(프로필·주문·리뷰·위시리스트·내 문의·비밀번호) · 찜(하트 초기 상태 + 낙관적 갱신) · 상품 문의 왕복(구매자 작성 → 셀러 답변) · 비밀번호 변경 시 전 세션 폐기 → `docs/roadmap/05-buyer-flow-complete.md`
- 셀러: 신청/상태 확인(`my/seller-apply`) · 콘솔 셸 + 대시보드(`/seller`) · 상품 등록/수정/게시 토글 · 주문/배송 · 정산 · 문의 답변(`seller/inquiries`) → `docs/roadmap/01-seller-core.md`, 셸·대시보드는 `01-2-seller-dashboard-inquiry.md`, 문의는 `05-buyer-flow-complete.md`
- 관리자: 대시보드 · 감사 로그 · 셀러 승인 · 상품 승인(=게시) · 주문 · 정산 확정/지급 · 운영 앱 소개(`ops-app`) → `02-admin-core.md`, `ex-audit-log-admin.md`
- 관리자 AI 어시스턴트(tool use 6종·SSE·멀티턴·eval 루프, 다음 = Phase 6b) → `docs/roadmap/ex-ai-assistant.md` · 채팅 화면 UX(도구 진행 표시·마크다운·명시적 중지·401 갱신·스크린리더, 전/후 측정) → `04-ai-chat-ux.md`
- 관리자 AI 의미 검색(리뷰·공개 문의, pgvector·Gemini 임베딩 — 운영 반영: 리뷰·문의 검색 켜짐) → `docs/roadmap/ex-ai-vector-search.md`(+phase1~4, `-portfolio-ready`, `-deploy`)
- RN 운영 앱 Ops Companion: Phase 0~8 운영 배포 + 외부 공개(preview APK·데모 계정·EAS Update·웹 체험판) → `ops-companion/README.md`, `docs/learning/ops-companion/`, 설계 `docs/roadmap/ops-companion-design.md` §9
- MCP 서버(어시스턴트 도구 6개, `/v1/admin/mcp`) + **MCP OAuth 2.1**(우리 백엔드 = 인가 서버, Next 동의 화면 `/oauth/consent`, Claude Code 는 CIMD — 운영 켬) + 웹 refresh 재사용 감지 복구 → `docs/roadmap/ex-mcp-practice.md`, `ex-mcp-oauth.md`, 학습 `docs/learning/oauth/`

**stub / 미완**
- 관리자 `categories`
- 자기 상품 구매·리뷰 차단 없음(자전거래) → `docs/roadmap/README.md` "이력서 뒤 후보" 12
- 인프라 잔여: `03-infra-nginx.md` §10(손님 IP 복원 4b · `next.config.js` 낡은 주석 정정)

## 6. 방향성
원래 우선순위(셀러 → 관리자 → nginx)는 완료. 다음 후보는 `docs/roadmap/README.md` 맨 끝 "이력서 뒤 후보" 표. 새 기능은 **시연 가능한 범위까지만** 문서에 적는다.

## 7. 문서 작성 규칙
저장소 문서의 목차·상태 지도는 `docs/README.md`(GitHub 연결로 분석하는 사람·AI 의 진입점) — roadmap·learning 문서를 더하거나 상태가 바뀌면 그 표도 고친다. `docs/etc/` 는 gitignore 라 저장소 문서에서 링크하지 않는다.
기능별 데이터 흐름 문서(`docs/etc/data-flow/NN-기능명/`, 로컬 전용·재검증 대상)를 작성할 때는 **먼저 `docs/etc/data-flow/DOC_GUIDE.md` 를 읽고** 그 규칙·템플릿을 따른다. (매 세션 로드를 피하려고 `@` import 하지 않는다 — 해당 폴더의 `CLAUDE.md` 가 필요할 때만 불러온다.)

## 8. 기능별 진입점 (이름만으론 못 찾는 곳)
- 웹 인증: `service/auth.ts` 의 `/auth/login` → baseURL `/api` → `app/api/auth/{login,refresh,logout}/route.ts`(Next BFF — refresh 쿠키를 Vercel 도메인으로 재발급). 나머지 `/api/*`(demo-login·me 포함)는 `next.config.js` rewrites 로 직행. 로그인/회원가입 훅은 레거시 `frontend/src/hook/`(단수).
- 토큰 상태: `service/auth-storage.ts`·`service/auth-channel.ts`(탭 간 동기화) + `contexts/AuthContext.tsx` + `lib/axios/axios-http-client.ts`(401 갱신). `middleware.ts` 는 `/admin`·`/seller` 만 보호. RSC 패칭은 axios 가 아니라 `lib/server-api.ts`.
- 콘솔 셸(관리자·셀러 공용): `components/console/` — `ConsoleShell`(틀) · `ConsoleSidebar`(메뉴, 현재 항목은 `nav.ts activeNavHref`) · `table-ui`(표 스타일·페이지네이션). 그룹별로는 항목만 정한다: `(admin)/admin/components/AdminSidebar` · `(seller)/seller/components/SellerSidebar` + `nav-items.ts`. 셀러 대시보드 = `hooks/seller-dashboard-query-options.ts`(목록 API 의 `meta.total` 조합) + `(seller)/seller/components/dashboard/` + 그래프 `lib/charts/seller-sales.ts`(일별 매출·상품별 TOP 5 — 최근 주문 100건을 화면에서 묶는다, 집계 API 없음)·`seller-order-status.ts`(상태 분포 — 상태별 `meta.total`). 확인 스크립트 `scripts/seller-console/`(관리자 화면 바이트 비교 포함).
- 로그인 필요 화면: `hooks/useRequireAuth.ts`(`/auth/me` 응답 뒤에만 `/login?redirect=`) — `/my/*` 는 `my/layout.tsx` 가, `cart`·`checkout` 은 각 화면이 부른다. 세션 일괄 폐기: `auth.service.ts revokeAllSessions`(refresh 전부 + Redis `sessions-revoked-at:<userId>` 이전 발급 access 거절) ← `user.service.ts changePassword`.
- 문의·찜(프론트): `service/{inquiry,wishlist,user}.ts` + `lib/react-query/{inquiry,wishlist,user}-query-options.ts` + `hooks/{useInquiry,useWishlist,useUser}.ts` · 폼 검증 `lib/validation/`(백엔드 DTO 와 같은 경계값) · 역할 판정 `lib/roles.ts` · 화면 확인 스크립트 `scripts/buyer-flow/`.
- 모바일 토큰: `backend/src/auth/auth.controller.ts` `X-Client: mobile` 분기 ↔ 앱 `ops-companion/src/lib/{config,api,token-storage}.ts`.
- 결제 후처리: `payment.service.ts` 가 `order.paid` emit → `order/listeners/order-event.listener.ts`(상태·Shipment·캐시). 웹훅 = `payment/webhook-signature.ts` + `portone-webhook-verifier.ts` + `nginx/default.conf` 발신 IP 제한.
- 이벤트 → 리스너: `order.created|paid|cancelled` → `order/listeners` · `order.completed` → `settlement/listeners`(정산 생성) · `review.*` → `review/listeners`(평점·AI 요약 stale·캐시) · `product.*` → `product/listeners`. `order.shipped|delivered`·`shipment.shipped` 는 리스너 없음.
- 상품 캐시(`products:detail:<id>`, `products:list:*`) 무효화는 4곳: `product.service.ts` + product/order/review 리스너.
- 어시스턴트 채팅(프론트): `app/(admin)/admin/assistant/` — `hooks/useAssistantStream` + `lib/`(순수 함수: `chat-message`·`delta-batcher`·`announcement`) + `service/admin-assistant.ts`(fetch 스트림·401 재시도·`stream/cancel`) + `service/assistant-sse.ts`(파서). 와이어 타입은 `shared/src/lib/types/assistant/`. 측정·검증 스크립트 `scripts/ai-chat/`.
- LLM(`intrastructure/ai/` 의 `LLM_CLIENT`) 사용처: `admin/assistant/`(도구 `assistant-tools.ts`, 디스패처 `assistant.service.ts executeTool`) · `ops/ops-analysis.service.ts` · `product/product-summary.service.ts`(리뷰 요약이 review 가 아니라 product 에).
- 의미 검색: `backend/src/search/` — 원본 저장 트랜잭션에서 `SearchIndexRecorder`(review/inquiry/demo/seed 가 호출) → 워커 `ReviewIndexScheduler`(이름과 달리 리뷰·문의 큐를 번갈아 처리) → `*-index.processor`/`*-index.store` → 조회 `semantic-search.service.ts`. 플래그 `AI_SEARCH_{REVIEWS,INQUIRIES,REVIEW_INDEX,INQUIRY_INDEX,WORKER}_ENABLED`. 평가 DB 는 별도 `docker-compose.search.yaml`(15433, `search:db:up`) · 평가 스크립트 `backend/eval/search/`.
- 프론트 브라우저 E2E: `frontend-e2e/`(Playwright — **Nx 프로젝트 아님**, 루트 `yarn e2e:frontend`, CI `frontend-e2e` job). 데이터 준비는 `backend-e2e/src/support/*` 를 그대로 import(`e2e-fe-checkout-` 접두, teardown 청소). 전제 = 백엔드 4000 + 운영 빌드(`NEXT_PUBLIC_API_URL=/api`, PowerShell 로 빌드) + 백엔드 `CORS_ORIGINS` 에 3100. PortOne 결제창은 열지 않는다. 상세 `docs/roadmap/ex-frontend-e2e.md`.
- MCP·OAuth: 서버 `admin/assistant/mcp/`(컨트롤러 가드 = `oauth/mcp-auth.guard.ts` — `MCP_OAUTH_ENABLED` 면 OAuth 토큰만, 아니면 웹 토큰) · 인가 서버 `backend/src/oauth/`(`mcp-oauth.provider.ts` 저장·발급, `oauth-clients.store.ts` DCR 루프백 + CIMD 허용 목록, `oauth-consent.controller.ts` 동의 API, `oauth-router.ts` = SDK 라우터를 `main.ts` 에서 **enableCors 앞에** mount — `/authorize`·`/token`·메타데이터는 `/v1` 밖) · 동의 화면 `frontend/src/app/(auth)/oauth/consent/` · 비밀번호 변경 → MCP refresh 폐기는 이벤트 `oauth/oauth.events.ts` · e2e `backend-e2e/src/security/{mcp-oauth,oauth-consent,refresh-reuse}`.
- 업로드: `product.controller.ts`(multer) → `main.ts` `express.static('/uploads')`(v1 밖) → `next.config.js` rewrites. Sentry 초기화: `backend/src/instrument.ts` · `frontend/src/instrumentation(-client).ts` + `sentry.*.config.ts` · `ops-companion/src/lib/sentry.ts`.

## 9. 전역 함정 (영역별 함정은 하위 CLAUDE.md)
- 백엔드는 `@shopping-mall/shared` 를 **값으로 import 금지** — `import type` + `typeof` 만(Nx webpack 이 외부화하는데 운영 이미지에 링크가 없어 `Cannot find module`). 예 `backend/src/ops/visitor-test.ts`.
- 옛 로컬 백엔드가 4000 을 쥐고 있으면 새 번들이 `EADDRINUSE`, e2e 는 옛 응답을 받는다 — `netstat -ano | grep :4000` 의 PID 시작 시각 확인.
- 병렬 Bash 는 cwd 를 공유한다 — 한쪽의 `cd` 때문에 `yarn add` 가 엉뚱한 `package.json` 에 들어간다. `yarn add` 는 손대지 않은 워크스페이스 `package.json` 의 서식도 다시 쓴다(내용 변화 없으면 `git checkout`).
- 브라우저는 same-origin 이어도 **POST·PATCH 에는 `Origin` 을 붙이고**(GET 은 안 붙임) Next rewrites 가 그대로 넘긴다 — 백엔드 `CORS_ORIGINS` 에 그 사이트가 없으면 GET 은 되는데 **쓰기만 500**(`Not allowed by CORS`). 로컬 3100 운영 빌드로 화면을 확인할 때 걸린다.
- `yarn nx serve backend` 는 cwd 가 backend 라 **`backend/.env`** 를 읽는다(루트 `.env` 가 아니다). backend/.env 의 `AI_SEARCH_*_ENABLED=true` 를 검색 테이블이 없는 DB(루트 `.env` 의 로컬 postgres:18-alpine)와 함께 쓰면 **문의 작성이 500** → 로컬 e2e 전에 플래그를 `false` 로 export.
- 같은 로컬 개발 DB(15432, pgvector 없음)는 SearchFoundation 이 적용되지 않아 그 뒤 마이그레이션(`McpOAuth`)도 순서상 못 들어간다 → **비밀번호 변경이 500**(플래그와 무관하게 `oauth_refresh_tokens` 를 갱신한다). OAuth·비밀번호 경로를 로컬에서 볼 때는 pgvector 컨테이너(`pgvector/pgvector:pg18`, 15434)에 `migrate.js` 후 그 DB 로 띄운다(`backend_e2e_harness` 방식). 운영 배포도 같은 이유로 **마이그레이션 먼저**.
- Vercel 프록시(rewrites)는 **브라우저의 연결 끊김을 백엔드로 전달하지 않는다**(nginx 에는 정상 완료로 찍힌다) — 스트림을 서버에서 멈추려면 `res.on('close')` 가 아니라 명시적 요청으로(`POST /admin/assistant/stream/cancel`). 로컬에서는 전파돼서 운영에서만 드러난다.
- 머지 직후 2~3분은 Vercel 운영이 옛 버전이다 — 운영 확인은 배포 완료(GitHub Deployments `success`) 뒤 강력 새로고침으로.
- **프론트는 머지 즉시 운영에 나가지만 백엔드는 수동 배포다** — 백엔드 변경이 딸린 PR 은 순서를 정하고 머지한다(새 API 를 쓰는 프론트면 백엔드 먼저). 이미 머지된 브랜치에 푸시한 커밋은 PR 에 들어가지 않는다.
- 시드 상품은 지금은 전부 `seller1@seed.com`(승인·비데모)에 붙어 있다(2026-10-16 개발 DB 339/339 확인). 셀러 없는 상품(`sellerId: null`)은 문의 작성 400 에 더해 **주문도 400**("판매자가 준비되지 않았습니다", 3cf48c4) — e2e 가 직접 만드는 무셀러 상품에만 해당. 시드 셀러는 `seller` 역할뿐일 수 있다(실제 승인 흐름은 `buyer`+`seller`).
- 전역 `ValidationPipe` 는 `whitelist + forbidNonWhitelisted`(2026-10-16) — DTO 에 class-validator 데코레이터가 없는 **본문·쿼리** 키는 400(`property x should not exist`). 새 DTO 필드에 데코레이터를 빼먹으면 그 필드를 보내는 화면이 깨지고, 프론트가 DTO 에 없는 키(쿼리 포함)를 보내면 그 화면이 깨진다. 점검 3종 `scripts/security/{check-dto-decorators,compare-request-types,list-api-surface}.mjs`, e2e `backend-e2e/src/security/`(D 스펙이 화면 본문·쿼리 그대로). 상세 `docs/roadmap/ex-security-api-boundary.md`. **화면이 부르지 않는 라우트는 §9 분류표에 근거가 있어야 하고, 없으면 지운다**(2026-10-20: 시드 엔드포인트 등 5개 삭제, `role-boundary` 의 `REMOVED_ROUTES` 가 404 를 고정 — 시드는 `SEED_PRODUCTS=true` 배치로만).
- 인증 상태는 "모름·있음·없음" 셋이다 — `/auth/me` 응답 전(`isLoading`)이나 다른 탭의 토큰을 기다리는 동안을 "없음"으로 읽으면 로그인한 사용자가 로그인 화면으로 튕긴다(`useRequireAuth`·`AuthContext isAwaitingTabToken`).
- 계정에 묶인 캐시는 로그인·로그아웃 때 같이 비운다 — 콘솔 가드의 역할 캐시(`ROLE_CHECK_QUERY_KEY`)가 남으면 다른 계정으로 로그인한 사람이 앞 계정의 역할로 판정된다. 이런 결함은 새로고침하면 사라지므로 확인은 **새로고침 없이** 한다(`scripts/seller-console/verify-role-switch.mjs`).
- 운영 postgres 는 `ansmoon/postgres-vector:18.6-0.8.7`(운영 18.6 기반 digest + LLVM 21 로 빌드, 2026-10-14 교체). 운영 postgres 이미지를 바꿀 때는 **실행 중인 마이너 버전과 기반 digest·LLVM 버전을 맞춰** `docker/postgres-vector/Dockerfile` 빌드 인자로 다시 빌드한다(낮은 마이너로 내리지 않는다). 의미 검색 워커(`AI_SEARCH_WORKER_ENABLED`)를 켜면 5분 reconcile 이 색인 기록 없는 원본을 **전부** 등록해 임베딩 무료 한도(1,000건/일)를 넘긴다 — 초기 색인 절차는 `docs/roadmap/ex-ai-vector-search-deploy.md`. 운영 이미지에는 search CLI 가 없다(SQL 로 대체).
- CSP(`frontend/next.config.js`)에 없는 출처는 브라우저가 조용히 막는다 — 업로드 미리보기(`blob:`)가 엑스박스였던 원인. 새 종류의 이미지·연결을 붙이면 CSP 부터 본다.
