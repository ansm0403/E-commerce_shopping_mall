# 인프라 완성까지 — 실행 로드맵

> 이 폴더는 "셀러 핵심기능 → 관리자 페이지 → 인프라(nginx)"까지의 단계별 계획이다.
> 큰 그림·컨벤션은 루트 `CLAUDE.md` 참조. 여기서는 **무엇을 / 어디에 / 어떻게** 만들지를 단계별로 적는다.

## 핵심 전제 (코드를 읽고 확인한 사실)

이 프로젝트는 **백엔드가 프론트보다 훨씬 앞서 있다.** 셀러·관리자 기능에 필요한
대부분의 API는 이미 구현·가드(역할)까지 걸려 있고, **프론트만 stub**(3줄 placeholder)다.
따라서 이 로드맵의 대부분은 "신규 백엔드 개발"이 아니라 **기존 백엔드에 프론트를 연결**하는 작업이다.

| 영역 | 백엔드 | 프론트 |
|---|---|---|
| 셀러 신청/승인 | ✅ 완성 | 신청폼만 일부, 관리자측 stub |
| 셀러 상품 등록/관리 | ✅ 완성 | stub |
| 셀러 주문/배송 | ✅ 완성 | stub |
| 셀러/관리자 정산 | ✅ 완성(경로 버그 ⚠) | stub |
| 관리자 주문/상품승인/셀러승인 | ✅ 완성 | stub |
| 관리자 대시보드 | ✅ 완성 | ✅ 완성 |

## 선행 검토

- [00-role-audit.md](./00-role-audit.md) — **3-Role(buyer/seller/admin) 인가·승인 로직 검토.** 셀러/관리자 화면 착수 전 필독(승인 로직 정합성, 토큰 staleness, 데모 가드).

## 계획 외 삽입 — 운영/관측성 (2026-06-14)

- [ex-sentry-slack.md](./ex-sentry-slack.md) — **Sentry 에러 추적 + Slack 알림 3종(CI / Claude 훅 / Sentry).** 숫자 시퀀스(셀러→관리자→인프라) **밖**에서, 기능 전달과 무관하게 운영 가시성을 먼저 확보하려고 **Step 0과 Step 1 사이에 끼어든 트랙**이다. 연동 과정의 엣지케이스 6건(Push Protection · isHeadersSent · node:async_hooks · 광고차단 · "새 이슈만 알림" · dev/운영 성능차) 회고를 담는다. 번호 대신 `ex-`(시퀀스 밖) 프리픽스를 쓴다.
- [ex-observability-map.md](./ex-observability-map.md) — **모니터링 체계 지도(2026-09-16, 실측판).** 흩어진 관측 자산을 4개 층위(인프라/애플리케이션/행위·보안/AI 품질)로 정리한 **한 장의 지도**. 핵심은 **장애 시나리오 10건 → 누가 먼저 알려주나 매트릭스** + 알림 라우팅 원칙 + 무료 플랜 경계선 + RN 앱이 들어올 자리 + 남은 과제 10건. 대부분의 수치가 **추정이 아니라 실측**이다(측정 방법은 §9). 드러난 사실: **알림 통로 둘이 이미 끊겨 있었다**(Sentry Slack 통합은 무료 플랜 불가로 수개월째 사망, UptimeRobot 다운 메일은 스팸함), **프론트 Sentry는 API 실패를 한 건도 못 잡는다**(대조군 실험 2회 재현), `/v1/health`는 postgres가 죽어도 200(실측), **Let's Encrypt 만료 메일은 2025-06 폐지**돼 인증서 감시가 사실상 0겹, EC2 다운 탐지 **5분 33초**. 같은 `ex-` 프리픽스.
- [../blog/sentry-axios-silent-failure.md](../blog/sentry-axios-silent-failure.md) — **(블로그 공개용) 프론트 Sentry가 API 장애를 못 잡던 문제.** 위 지도에서 드러난 최대 사각지대의 원인 분석과 **수정 전/후 코드**. axios가 `Promise.reject`로 넘긴 에러를 TanStack Query가 받는 순간 "처리된 예외"가 되어 Sentry의 자동 포착 경로(`onunhandledrejection`)를 타지 않는다. 대조군을 세운 측정 방법, 무엇을 보내고 무엇을 버릴지 기준, `fingerprint`와 알림 룰이 엮여 생기는 함정까지. 저장소 문서가 아니라 **외부 독자용**이라 `docs/blog/`에 둔다.
- [ex-audit-log-admin.md](./ex-audit-log-admin.md) — **관리자 감사로그 조회(계획서).** Sentry(기술적 예외)와 상보적인 "행위/보안 기록" 뷰어를 관리자 페이지에 붙이는 작업. 로드맵상 Step 5(후순위)지만 읽기 전용·백엔드 완성이라 독립적이어서 운영 가시성 트랙으로 당겨온다. 핵심: **(1) 라우트 이중 prefix 버그 일괄 수정**(아래 선결 과제 참조), **(2) 시드 재기준화·확장**(시드가 실행시각 기준 backdate라 시간이 지나면 그래프에서 사라짐), **(3) 프론트 뷰어 2면(트리아지 요약 + 포렌식 검색)**. 같은 `ex-` 프리픽스.

## 계획 외 삽입 — AI 통합 (2026-06-15)

- [ex-ai-assistant.md](./ex-ai-assistant.md) — **관리자 AI 어시스턴트(사내 데이터 + LLM 연동).** 관리자가 자연어로 사내 데이터를 질의하면 AI가 **tool use(function calling)** 로 기존 NestJS 서비스를 호출해 실 DB로 답하는 챗봇. 채용 공고의 "사내 데이터와 LLM 연동" 핵심 역량을 실데이터로 증명하는 트랙이라 시퀀스 밖에서 당겨온다. **MVP(Phase 0~3) 완료**: 프로바이더 비종속 `LlmClient`(현재 Gemini 무료티어 `gemini-3.1-flash-lite`, 추후 Claude) + SSE-over-POST 스트리밍 + 멀티턴(인메모리) + `get_sales_summary` 도구(→ `DashboardService`). 트러블슈팅 핵심: Gemini 3.x function calling의 `thought_signature` 보존, thinking 모델의 스트리밍 체감. 같은 `ex-` 프리픽스. **진행**: Phase 2.5(대화 DB 영속화)·Phase 4(도구 3종)·**Phase 5a RAG**(`summarize_reviews`/`summarize_inquiries` — 상품/카테고리(하위)·평점·상태·기간 필터, 작성자 미반환 + `scrubText` PII 스크럽, 문의 시드 + 양쪽 실데이터 e2e) 완료(2026-06-16). 5b(임베딩/pgvector)는 보류(D3). **Phase 5c(구매자 상품 리뷰 자동 요약, SWR 캐시) 완료(2026-06-16)**: `ProductSummaryEntity`(테이블 `product_summaries`)/`ProductSummaryService`(ProductModule) + public `GET /v1/products/:id/review-summary` + 리스너 stale 편승. 읽기는 SWR(낡아도 즉시 반환 + 백그라운드 재생성, 상품 페이지는 LLM 비동기 대기 안 함), 비용 가드(throttle 10분 + 동시 1건 CAS 락, 콜드는 INSERT-as-CAS), `scrubText` 공용 유틸 승격. 콜드→fresh→stale→CAS 4종 e2e 실측. **다음**: Phase 6(프롬프트 캐싱).

- [ex-ai-vector-search.md](./ex-ai-vector-search.md) — **관리자 AI 의미 검색(pgvector + Gemini 임베딩, 2026-10-13~).** 위 5b(보류)를 실제로 착수한 트랙. 표현이 다른 리뷰·공개 문의 원문을 뜻으로 찾아 `summarize_reviews(query)`·`summarize_inquiries(query)` 가 원문 ID·마스킹 인용으로 답한다. **1~4단계(기반·리뷰 색인·리뷰 검색·공개 문의 검색) 구현 — PR #70·#71 머지, 2026-10-14 운영 배포(pgvector 이미지 교체·마이그레이션), 2026-10-16~17 초기 색인 완료, 운영 리뷰·문의 검색 켜짐**. 초기 색인 절차는 [deploy](./ex-ai-vector-search-deploy.md). 단계별 기록 `ex-ai-vector-search-phase1~4.md`, 남은 평가·시연은 [portfolio-ready](./ex-ai-vector-search-portfolio-ready.md)·[portfolio-demo](./ex-ai-vector-search-portfolio-demo.md). 5단계 배송 정형 조회(`query_data`)·6단계 집계(`aggregate_data`)는 미구현. 같은 `ex-` 프리픽스.

## 계획 외 삽입 — 리뷰 프론트 (2026-06-16)

- [ex-review-frontend.md](./ex-review-frontend.md) — **구매자 리뷰 기능 프론트 구현 + 지원 백엔드 보강.** 백엔드 `ReviewService`는 완성됐으나 프론트 리뷰 로직·UI가 전무(상품 상세는 평점분포 하드코딩·목록 정적 플레이스홀더, `my/reviews`는 stub)인 상태를 실기능으로 채운다. 핵심: **(1) 평점 분포 집계 엔드포인트 신설**, **(2) 목 리뷰 시드(전 상품 커버리지, 합성 orderId) + 시드 주문 `999999`→실제 productId 교체(쓰기 흐름 시연)**, **(3) 프론트 3면**(상품상세 리뷰 탭·주문상세 작성 진입·`my/reviews`). v1은 텍스트+별점만(이미지 후속). [ex-ai-assistant.md](./ex-ai-assistant.md) Phase 5c(AI 요약)와 연계. 같은 `ex-` 프리픽스.

## 계획 외 삽입 — 2026-09-29 이후

> 각 문서의 상태·갱신 날짜를 모은 전체 지도는 [../README.md](../README.md)(문서 안내).

- [ex-payment-concurrency.md](./ex-payment-concurrency.md) — verify(브라우저) ∥ PortOne 웹훅 경합을 코드로 재현하고 운영에서 측정.
- [ex-a11y-bundle.md](./ex-a11y-bundle.md) — Dynamic import 전후 번들 비교 + 접근성 수정·재측정(원본 `a11y/*.json`).
- [06-ui-design-refresh.md](./06-ui-design-refresh.md) · [06-ui-design-refresh-2.md](./06-ui-design-refresh-2.md) — 구매자 UI 디자인 개편 1차·2차.
- [ex-security-api-boundary.md](./ex-security-api-boundary.md) · [ex-security-api-surface.md](./ex-security-api-surface.md) — 화면 밖 API 경계 재점검(변조 경로 재현 → 실패 테스트 → 수정)과 점검 분모.
- [ex-frontend-e2e.md](./ex-frontend-e2e.md) — Playwright 결제 동선 브라우저 E2E 8건 + CI job(PR #85 머지).
- [ex-mcp-practice.md](./ex-mcp-practice.md) → [ex-mcp-oauth.md](./ex-mcp-oauth.md) — 어시스턴트 도구 6개를 MCP 서버로 노출하고, 인증을 OAuth 2.1 로 전환.

## 우선순위 / 단계

| Phase | 문서 | 목표 | 비중 |
|---|---|---|---|
| **1** | [01-seller-core.md](./01-seller-core.md) | 셀러 핵심: 상품 등록·관리, 주문/배송, 정산 조회 | ✅ 2026-07-28 |
| **1-2** | [01-2-seller-dashboard-inquiry.md](./01-2-seller-dashboard-inquiry.md) | 셀러 센터 완성: 관리자 셸 공유 `(seller)` 그룹 · 대시보드(기존 API 조합) · 상품 문의(구매자 → 셀러 → 관리자) | ✅ 2026-10-05 — 문의 3면은 [05](./05-buyer-flow-complete.md), 콘솔 셸·대시보드는 이 문서 §10 (남은 것: 프론트 테스트 1개) |
| **2** | [02-admin-core.md](./02-admin-core.md) | 관리자 핵심: 셀러 승인, 상품 승인, 주문 관리, 정산 지급 | 높음 |
| **2-2** | [02-2-buyer-mypage.md](./02-2-buyer-mypage.md) | 구매자 마이페이지: 프로필·위시리스트·내 문의·비밀번호 | ✅ [05](./05-buyer-flow-complete.md) 에서 완료(2026-10-05) |
| **3** | [03-infra-nginx.md](./03-infra-nginx.md) **(v2 · 완주)** + [런북](./03-infra-nginx-runbook.md) | nginx 리버스 프록시 + HTTPS(`api.ansmoon.dev`) + AWS 계정 이관 | ✅ 2026-09-15 |
| **4** | [04-ai-chat-ux.md](./04-ai-chat-ux.md) | AI 채팅 UX: 관리자 어시스턴트 화면을 프론트 관점으로 완성(도구 진행 표시·마크다운·중지의 서버 전파·401 갱신·IME·스크린리더·스크롤) + 전/후 측정 | ✅ 구현 완료 2026-10-04(전/후 측정 §5-3, ①~⑥ 운영 확인) |
| **5** | [05-buyer-flow-complete.md](./05-buyer-flow-complete.md) | 구매자 흐름 완결(실행 문서): 02-2 전체 + 01-2 의 문의 3면을 묶음. 새로 확인한 결함 5건(응답 `id` 누락·셀러 인덱스 stub·찜 초기 상태 반대 동작·데모 계정 비밀번호 변경 가능·새로고침 시 로그인 튕김) 포함 | ✅ 2026-10-05 (PR #63·#64·#65 + 마무리 PR). 진행 중 추가된 것: 비밀번호 변경 시 전 세션 폐기 · 탭 간 로그인 동기화 · 위시리스트 사진 · 업로드 미리보기(CSP) · 셀러 센터 메뉴 표시 — 문서 §10 |

"필수 기능 우선" 원칙: 각 Phase 안에서도 **(A) 필수 = 시연에 반드시 필요** / **(B) 후순위**로 나눈다.
카테고리 관리·문의 답변 등은 후순위.

## 확정 구현 순서 (이 순서로 작업한다)

> 문서는 **행위자별**(셀러/관리자/인프라)로 정리했지만, 구현은 **수직 슬라이스**로 진행한다.
> 이유: 셀러가 되려면 관리자 승인이 필요하므로 "셀러 신청(1①)"과 "관리자 승인(2①)"은 한 쌍이고,
> 승인 UI 없이 셀러 기능을 만들면 시연·검증이 불가능하다(데모 관리자는 `DemoAccountGuard`로 차단됨).
> 각 Step은 그 자체로 **끝까지 시연 가능**해야 한다.

| Step | 내용 | 묶이는 문서 항목 |
|---|---|---|
| ✅ **0. 기반 정리** | 정산 `v1/` prefix 수정 · `approve()` 트랜잭션화 · 토큰 staleness 방침 결정 · 서비스 정합성 테스트 보강 (commit `84a83f4`) | [00-role-audit](./00-role-audit.md) §7 |
| **1. 셀러 온보딩** | 셀러 신청/상태 + 관리자 셀러 승인/반려 (→ 셀러 기능 잠금 해제) | 01 ① + 02-A ① |
| **2. 상품** | 셀러 상품 등록/관리 + 관리자 상품 승인/반려 | 01 ② + 02-A ② |
| **3. 주문/배송** | 셀러 주문·배송 처리 + 관리자 전체 주문 관리 | 01 ③ + 02-A ③ |
| **4. 정산** | 셀러 정산 조회 + 관리자 정산 확정/지급 (prefix는 Step 0에서 해결) | 01 ④ + 02-A ④ |
| **5. 후순위 화면** | 셀러 대시보드 요약 → 관리자 감사로그 → 카테고리·문의(가장 후순위) | 01-B / 02-B |
| ✅ **6. 인프라** | nginx 리버스 프록시 + 4000 비공개 + TLS **(완료 2026-09-15)** — 새 AWS 계정 EC2 에 nginx+certbot 구축, `https://api.ansmoon.dev` 전환. 남은 것은 [v2 §10](./03-infra-nginx.md) 후속 과제 | [03-infra-nginx](./03-infra-nginx.md) · [런북](./03-infra-nginx-runbook.md) |
| **7. 주문 입력 리팩터링** | createOrder `cartItemIds → items[]` 분리 (셀러·주문 흐름 안정화 후) | 메모리 `order_input_refactor` |

각 Step DoD는 "구매자/셀러/관리자 한 흐름으로 끊김 없이 동작"이며, Step 1~4가 끝나면 셀러↔관리자 양방향 시나리오가 완성된다.

## 공통 작업 패턴 (모든 Phase 프론트 작업에 적용)

기존 코드(예: `service/order.ts`, `hooks/order-query-options.ts`, 대시보드)에서 검증된 방식 그대로 따른다.

1. **API 클라이언트**: `frontend/src/service/<domain>.ts`에 함수 추가.
   - `authClient`(인증 필요) 사용. 경로는 전역 prefix 제외하고 `/seller/...`, `/admin/...` 식으로.
   - 예: `authClient.get('/seller/orders', { params })` (참고: `service/order.ts`)
2. **타입**: 가능하면 `@shopping-mall/shared`의 타입 재사용, 없으면 `frontend/src/model/`에 추가.
3. **데이터 패칭**: TanStack Query. `hooks/<domain>-query-options.ts` + `hooks/use<Domain>.ts` (참고: `hooks/order-query-options.ts`, `hooks/useDashboardQuery.ts`).
4. **페이지**: 해당 stub `page.tsx`를 실제 UI로 교체. 목록은 page/cursor 페이지네이션 백엔드 응답 형식에 맞춤.
5. **권한**: 셀러 라우트는 `(main)/seller/*`(SELLER 역할), 관리자 라우트는 `(admin)/admin/*`(`middleware.ts` + `AdminGuard`로 보호됨). 프론트에서도 비셀러/비관리자 접근 시 안내·리다이렉트.

## 가로지르는 선결/정리 과제 (착수 전 확인)

- ✅ **라우트 이중 prefix 버그 (무리) — 해결(2026-06-14)**: 전역 prefix가 이미 `/v1`(`main.ts:85`)인데 일부 컨트롤러가 `@Controller('v1/...')`로 한 번 더 붙여 실제 경로가 `/v1/v1/...`가 되던 문제. 정산은 Step 0(`84a83f4`)에 정정 완료, **남은 무리(`audit`/`wish-list`/`inquiry`/`user`/`review`)는 [ex-audit-log-admin.md](./ex-audit-log-admin.md) §2(Step A)에서 일괄 수정 완료** — 새 경로 200/401·옛 경로 404 curl 검증. 프론트 회귀 지점은 `wishlist.ts:11`(토글) 하나뿐이라 한 쌍으로 수정.
- ⚠ **역할 변경 후 토큰 staleness**: 인가는 "토큰에 박힌 역할" 기준이라, 셀러 승인 직후에도 본인 토큰이 갱신되기 전(재로그인/refresh, access 15분)까지는 셀러 API가 403. 프론트는 `/auth/me`(DB fresh)로 메뉴를 띄우므로 "메뉴는 보이는데 API는 막힘"이 생길 수 있다. 셀러 승인 화면 설계 시 재로그인 안내/강제 토큰 갱신 고려. (상세 [00-role-audit.md](./00-role-audit.md) §2,§6)
- ✅ **구현 완료(2026-06-14)**: 관리자 감사로그 조회 — `GET /v1/admin/audit-logs`(`@Roles(ADMIN)` + `AuditLogQueryDto` 필터). prefix 버그 수정, 응답 DTO에 행위자 닉네임/이메일 보강(`getAuditLogs` user 일괄 조인), `success` 필터 boolean 변환 버그(`enableImplicitConversion`) 수정, 시드 버킷 B·C 확장, 프론트 뷰어 2면(트리아지+포렌식) 구현. 상세 [ex-audit-log-admin.md](./ex-audit-log-admin.md).
- ❓ **확인 필요(미점검)**: 셀러 문의 답변 엔드포인트(`inquiry/`)의 존재·역할 가드. 해당 Phase 착수 시 컨트롤러를 직접 읽어 확정(없으면 그 화면은 후순위로). (`inquiry`도 위 prefix 버그 무리에 포함)
- **DTO 출처**: 셀러 상품등록 폼은 `backend/src/product/dto/create-product.dto.ts`를 진실의 원천으로 필드 구성(name·description·price·brand 필수, stockQuantity·categoryId·salesType·discountRate 선택). 카테고리별 specs(JSONB)는 후순위.

## 이력서 뒤 후보 (2026-09-28 정리 — 미구현, "다음 단계로 검토 중")

> README 갱신(2026-09-28) 때 인수인계 문서 `_next-session-readme.md` 에서 옮겨 왔다. README 나 이력서에 쓸 때는 **미구현임을 명시**하고 구현된 것과 같은 줄에 섞지 않는다. 우선순위 순.


| # | 후보 | 왜 | 크기 | 출처 |
|---|---|---|---|---|
| 1 | **유사 인시던트 힌트** — 최상단 프레임(파일·함수) + 에러 타입이 같으면 "이전에 채점된 비슷한 인시던트"를 S4·S5 에 **힌트로만** 표시(채점을 합치지 않음) | 같은 자리·같은 에러는 Sentry 가 이미 한 이슈로 묶는다(사용자 통찰 2026-09-28: "그것만 자동으로 묶여도 웬만하면 커버"). 남는 것은 "원인은 같고 자리가 다른" 경우인데, AI 라벨링은 기준이 애매하고 설명이 안 되므로 **기계적 기준 + 힌트**가 정직한 선. 지식 이전은 이미 few-shot 이 담당 | 1~2일. DB 변경 0(조회 시 계산) | 부록 §7 대화, 설계 §9 |
| 2 | **관리자 대시보드 역방향 위젯** — 웹 대시보드에 최근 인시던트·분석 상태·채점 요약 카드 | 지금은 웹 → 앱 방향만 있다(운영 앱 페이지). 앱 → 웹이 있으면 "한 데이터를 두 화면이 본다"가 완성 | 2~3일. 백엔드는 기존 `/ops/*` 재사용 | 웹→앱 연동 계획 "버린 안 ②" |
| 3 | **방문자 테스트 세션 저장** — 보낸 코드·시각을 localStorage 에 두어 PC 에서 보내고 폰에서 같은 페이지를 열어도 "앱에서 열기"가 보이게 | 지금은 보낸 브라우저에서만 버튼이 뜬다(2026-09-27 실기기에서 발견, 임시로 "폰에서 다시 보내기" 안내) | 반나절 | 설계 §9 실측 |
| 4 | **범용화 3단계** — ① 설정 테이블(Sentry 프로젝트·저장소·폴더·서비스 지도) ② 독립 서비스 분리 ③ 다른 사람이 가입하는 SaaS | 서비스 지도·저장소·폴더가 코드에 박혀 있어 회사가 바뀌면 ①은 필요. ②③은 수주~수개월 | ① 3~5일 / ② 4~7일 / ③ 수개월 | 설계 §9 확장 메모 |
| 5 | **AI 어시스턴트 Phase 6b(compaction)** | 멀티턴 대화가 길어지면 컨텍스트 상한. Claude 전환(`cache_control`)과 같이 하면 비용 절감까지 | 2~3일 | `ex-ai-assistant.md`, 메모리 `ai_assistant_track` |
| 6 | **스켈레톤 채우기** — 셀러 대시보드·문의, 관리자 카테고리 (→ 구매자 쪽과 셀러 문의는 [05](./05-buyer-flow-complete.md) 에서 완료. 셀러 대시보드·셸은 [01-2](./01-2-seller-dashboard-inquiry.md) 에서 완료. 남은 것 = 관리자 카테고리) | CLAUDE.md §5 "비어 있음". 이력서엔 stub 으로 명시돼 있으면 됨 | 각 1~2일 | CLAUDE.md §5 |
| 7 | **nginx 도입** — Vercel rewrites 프록시 대체 | CLAUDE.md §6 3순위. 현재 `api.ansmoon.dev` HTTPS 는 되어 있어 급하지 않음 | 1~2일 | 메모리 `nginx_track` |
| 8 | **BFF refresh·logout 손님 IP 전달** — `frontend/src/app/api/auth/{refresh,logout}/route.ts` 도 login 처럼 `X-Forwarded-For` 를 넘긴다 | 지금은 login 만 넘겨서, refresh·logout 때 백엔드 `@Ip()` 가 손님이 아니라 Vercel 서버 IP 를 기록한다(refresh 토큰 기록·감사 로그 부정확). 03-infra-nginx §10 12-1(4b, 손님 IP 복원)과 같은 주제라 함께 처리 | 헤더 2줄(반나절, 4b 와 묶으면 4b 크기) | CLAUDE.md 슬림화 회귀 테스트(2026-10-03) |
| 9 | **정산 생성 유실 보강** — 구매확정 후 정산이 없는 주문을 찾아 다시 만드는 재처리 | `order.completed` 리스너(`settlement/listeners`)는 `withRetry` 3회가 모두 실패하면 에러 로그만 남기고 끝난다 → 주문은 COMPLETED 인데 정산이 없는 상태가 가능하고 재처리 장치가 없다(`with-retry.ts` 주석 "추후 Bull Queue, Outbox"). 자동 구매확정 Cron(`autoCompleteOrders`)은 트랜잭션 없이 `update` → `emit`(리스너가 멱등이라 이중 생성은 없음) | 재처리 배치 반나절~1일 / Outbox 2~3일 | 같은 회귀 테스트 |
| 10 | **`SettlementSummaryDto` 정리** — 쓰거나 지우기 | 선언만 있고 사용처가 없다. `GET seller/settlements/summary`(`getSummary`)에 `@Serialize` 가 없어 응답은 `getSellerSummary()` 반환 객체 그대로 → DTO 를 고쳐도 응답이 안 바뀐다(오해 유발) | 30분 | 같은 회귀 테스트 |
| 11 | **AI 분석 `SERVICE_MAP` 사실 갱신** — `ops-analysis.service.ts` 125~126행 | "CORS_ORIGINS 는 프론트 도메인 하나뿐" · "운영 앱은 Origin 을 보내지 않는다"가 웹 체험판(2026-09-30, 브라우저라 Origin 이 붙고 CORS_ORIGINS 에 등록됨) 이후 사실과 다르다. 고치면 주석 규칙상 버전 접미사 `.1` → `.2` — 기존 v1.1·v3.1 측정과 직접 비교가 끊기므로 재측정 여부와 함께 결정 | 1시간 + 재측정 판단 | 같은 회귀 테스트 |
| 12 | **자기 상품 구매·리뷰 차단(자전거래 방지)** — 셀러가 자기 상품을 주문하거나 자기 상품에 리뷰·문의를 쓰지 못하게(또는 쓰면 표시) | 이 프로젝트의 셀러는 구매자 역할을 함께 갖는다(승인 시 `buyer`+`seller`). 그래서 자기 상품을 사서 판매량을 올리고 구매확정 뒤 리뷰까지 쓰는 길이 열려 있다 — 주문·장바구니·리뷰 서비스에 "자기 상품인지" 검사가 보이지 않는다(2026-10-05 코드를 훑어본 수준, 재현 안 함). 플랫폼이 실제로 막는 것은 셀러의 쇼핑이 아니라 이 자전거래다 | 주문 생성·리뷰 작성에 소유 검사 + e2e 반나절~1일. 먼저 재현부터 | [05](./05-buyer-flow-complete.md) §10 "셀러 센터 사용감" 대화 |

사용자 액션(코드 아님): Sentry 프론트 프로젝트의 프로브 이슈 — 5건 중 1건(x.map) Resolve 완료, 나머지 4건은 Auto Resolve 14일이 정리한다(2026-09-28 조회).

