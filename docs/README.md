# 문서 안내 — 이 저장소를 분석할 때 먼저 읽는 곳

> 대상: 이 저장소를 처음 보는 사람과 AI(claude.ai·Claude 앱의 GitHub 연결 등). **코드를 실행하지 못하고 커밋된 파일만 읽는다**고 가정한다.
> 기준일: 2026-12-05. 문서를 더하거나 문서의 상태가 바뀌면 이 표도 같이 고친다.

## 1. 먼저 읽을 세 파일

| 순서 | 파일 | 알 수 있는 것 |
|---|---|---|
| 1 | [루트 README](../README.md) | 프로젝트 소개 · 아키텍처 · 화면에서 시연 가능한 기능 · 로컬 실행 · ERD/API 요약. **2026-09-28 기준**이라 그 뒤 트랙(보안 경계 · 의미 검색 · 프론트 E2E · MCP · OAuth)은 본문에 없다 → 이 문서 §5 |
| 2 | [CLAUDE.md](../CLAUDE.md) | **현재 구현 상태(§5)** · 기능별 코드 진입점(§8) · 전역 함정(§9). 가장 자주 갱신된다. 영역별 규칙은 [backend](../backend/CLAUDE.md) · [frontend](../frontend/CLAUDE.md) · [ops-companion](../ops-companion/CLAUDE.md) |
| 3 | 이 문서 | 어떤 문서가 현행이고 어떤 문서가 옛 기록인지, 질문별로 어디를 보면 되는지 |

## 2. 무엇을 믿을까 — 출처 우선순위

서로 다르게 적혀 있으면 **위쪽을 믿는다.**

1. **코드와 테스트** — `backend/src` · `frontend/src` · `ops-companion/src` · `shared/src`. 테스트는 `backend-e2e/src/{backend,security}` · `frontend-e2e/` · 각 `*.spec.ts(x)`, CI 는 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).
2. **CLAUDE.md 4개** — 현재 상태 · 규칙 · 함정. 날짜와 경과는 일부러 적지 않는다(그건 roadmap 에).
3. **`docs/roadmap/`** — 트랙별 설계와 완료 기록. 각 문서는 **작성 시점의 사실**이다. 같은 문서 안에서도 뒤쪽 진행표·정정이 앞쪽 계획보다 최신이다.
4. **루트 README** — 2026-09-28 시점의 소개. 코드 규모·측정치도 그 시점 값.
5. **`docs/` 바로 아래 옛 문서(2026-03~06)** — 라우트 그룹 · nginx · DB 마이그레이션 도입 전의 기록. 현재 코드와 다를 수 있다(§6).

## 3. 저장소에 없는 것

- **`docs/etc/`(gitignore)** — 이력서·포트폴리오 원고, 블로그 초안, 기능별 데이터 흐름 문서(`data-flow/`), 면접 준비. 일부 roadmap 문서와 CLAUDE.md 가 이 폴더를 언급하지만 여기서는 열 수 없다. 데이터 흐름 문서는 오래돼 재검증 대상이므로, 흐름은 **코드와 CLAUDE.md §8 에서 다시 따라가는 편이 정확하다.**
- **실행 결과** — 운영 서버 상태, 운영 DB 수치, 테스트 통과 여부는 문서에 적힌 측정 기록으로만 알 수 있다. 측정 원본 일부는 JSON 으로 남아 있다(§5-4).
- **비밀값** — `.env` 는 없다. 변수 목록과 설명은 `backend/.env.example` · `frontend/.env.example` · `ops-companion/.env.example`.

## 4. 질문별로 읽는 순서

| 질문 | 문서 (앞에서부터) | 코드·테스트 |
|---|---|---|
| 전체 구조·기술 선택 | [README](../README.md) §1~2 → [CLAUDE.md](../CLAUDE.md) §1~4 → [옛 README](history/README-2026-06-14.md)(스택을 고른 이유) | `nx.json`, `backend/src/main.ts` · `backend/src/app/app.module.ts`, `frontend/src/app/` 라우트 그룹 |
| 프론트엔드 역량 | [frontend/CLAUDE.md](../frontend/CLAUDE.md) → [04 AI 채팅 UX](roadmap/04-ai-chat-ux.md) → [05 구매자 흐름](roadmap/05-buyer-flow-complete.md) → [01-2 셀러 콘솔](roadmap/01-2-seller-dashboard-inquiry.md) → [번들·접근성](roadmap/ex-a11y-bundle.md) → [프론트 E2E](roadmap/ex-frontend-e2e.md) | `frontend/src`, `frontend-e2e/`, `scripts/{a11y,ai-chat,buyer-flow,seller-console}` |
| 백엔드 설계·도메인 | [backend/CLAUDE.md](../backend/CLAUDE.md) → [00 역할 검토](roadmap/00-role-audit.md) → [01 셀러](roadmap/01-seller-core.md) · [02 관리자](roadmap/02-admin-core.md) → [DB 마이그레이션](roadmap/ex-db-migration.md) | `backend/src/<기능>/`, `backend/src/database/migrations/`, `shared/src/lib/types/` |
| 결제·주문 정합성 | [결제 동시성](roadmap/ex-payment-concurrency.md) → [05](roadmap/05-buyer-flow-complete.md) | `backend/src/payment/`, `backend/src/order/listeners/`, CLAUDE.md §8 "결제 후처리" |
| 보안 | [API 경계 재점검](roadmap/ex-security-api-boundary.md) → [API 표면 대조](roadmap/ex-security-api-surface.md) → [MCP OAuth](roadmap/ex-mcp-oauth.md) | `backend-e2e/src/security/`, `scripts/security/`, `backend/src/oauth/` |
| AI 기능(LLM·검색·MCP) | [AI 어시스턴트](roadmap/ex-ai-assistant.md) → [의미 검색](roadmap/ex-ai-vector-search.md)(+[배포](roadmap/ex-ai-vector-search-deploy.md)) → [MCP 연습](roadmap/ex-mcp-practice.md) → [MCP OAuth](roadmap/ex-mcp-oauth.md) | `backend/src/admin/assistant/`(`mcp/` 포함), `backend/src/intrastructure/ai/`, `backend/src/search/`, `backend/eval/` |
| 인프라·배포·관측성 | [03 nginx](roadmap/03-infra-nginx.md)(+[런북](roadmap/03-infra-nginx-runbook.md)) → [관측성 지도](roadmap/ex-observability-map.md) → [Sentry·Slack](roadmap/ex-sentry-slack.md) | `docker-compose.prod.yaml`, `nginx/`, `.github/workflows/ci.yml`, `backend/src/instrument.ts` |
| 운영 앱(React Native) | [ops-companion/README](../ops-companion/README.md) → [설계](roadmap/ops-companion-design.md) §9 → [학습 노트](learning/ops-companion/README.md) | `ops-companion/src`, `backend/src/ops/`, `scripts/probe/` |
| 남은 일·미구현 | [CLAUDE.md](../CLAUDE.md) §5 "stub / 미완" → [roadmap README](roadmap/README.md) "이력서 뒤 후보" 표 | — |

## 5. 문서 지도

상태: **완료** = 문서가 다룬 범위의 구현·검증 끝 · **계획→완료** = 계획서로 시작해 결과가 뒤에 덧붙음 · **실행은 다른 문서** = 계획만 남고 실행 기록은 링크된 문서 · **참고** = 런북·측정·인수인계. 날짜는 내용을 마지막으로 고친 날(2026-12-05 링크·안내 정리만 한 것은 제외).

### 5-1. roadmap — 번호 트랙(원래 순서)

| 문서 | 내용 | 상태 | 갱신 |
|---|---|---|---|
| [README](roadmap/README.md) | 로드맵 목차 · 확정 구현 순서 · **이력서 뒤 후보(미구현)** | 목차 | 2026-10-17 |
| [00-role-audit](roadmap/00-role-audit.md) | buyer/seller/admin 인가·승인 로직 검토 | 완료 | 2026-07-28 |
| [01-seller-core](roadmap/01-seller-core.md) | 셀러 신청 → 상품 → 주문/배송 → 정산 | 완료 | 2026-10-05 |
| [01-2-seller-dashboard-inquiry](roadmap/01-2-seller-dashboard-inquiry.md) | 셀러 콘솔 셸 · 대시보드(§10) · 문의 | 셸·대시보드 완료, 문의는 05 | 2026-10-05 |
| [02-admin-core](roadmap/02-admin-core.md) | 관리자 셀러·상품 승인, 주문, 정산 | 완료(항목별 표시) | 2026-07-28 |
| [02-2-buyer-mypage](roadmap/02-2-buyer-mypage.md) | 구매자 마이페이지 계획 | 실행은 05 | 2026-10-05 |
| [03-infra-nginx](roadmap/03-infra-nginx.md) · [런북](roadmap/03-infra-nginx-runbook.md) | nginx + HTTPS + AWS 계정 이관 (v2 완주 기록) | 완료, 잔여 §10 | 2026-10-20 |
| [04-ai-chat-ux](roadmap/04-ai-chat-ux.md) | 관리자 AI 채팅 화면 — 스트리밍·중지·401·스크린리더 + 전/후 측정 | 완료 | 2026-10-05 |
| [05-buyer-flow-complete](roadmap/05-buyer-flow-complete.md) | 구매자 흐름 완결(마이페이지·찜·문의·세션 폐기) | 완료 | 2026-10-23 |
| [06-ui-design-refresh](roadmap/06-ui-design-refresh.md) · [-2](roadmap/06-ui-design-refresh-2.md) | 구매자 UI 디자인 개편 1차 · 2차 | 완료(main 반영) | 2026-10-11 |

### 5-2. roadmap — 계획 외 트랙(`ex-`)

| 문서 | 내용 | 상태 | 갱신 |
|---|---|---|---|
| [ex-sentry-slack](roadmap/ex-sentry-slack.md) | Sentry + Slack 연동. **Sentry→Slack 알림은 그 뒤 끊김을 확인** — 최신 판단은 관측성 지도 | 완료(일부 정정됨) | 2026-09-16 |
| [ex-observability-map](roadmap/ex-observability-map.md) | 장애 시나리오 10건 × 누가 먼저 알려주나, 실측 | 완료 | 2026-09-20 |
| [ex-audit-log-admin](roadmap/ex-audit-log-admin.md) | 관리자 감사 로그 뷰어 + 이중 prefix 버그 일괄 수정 | 계획→완료(§0-1) | 2026-06-14 |
| [ex-review-frontend](roadmap/ex-review-frontend.md) | 리뷰 프론트 + 평점 분포 API + AI 요약 연결 | 계획→완료(§8-1) | 2026-06-16 |
| [ex-ai-assistant](roadmap/ex-ai-assistant.md) | 관리자 AI 어시스턴트 — tool use · SSE · 멀티턴 · eval 루프 | 진행(다음 Phase 6b) | 2026-10-14 |
| [ex-ai-vector-search](roadmap/ex-ai-vector-search.md) | 리뷰·공개 문의 의미 검색(pgvector + Gemini 임베딩). 하위 문서는 §5-4 | 1~4단계 완료·운영 켬, 5~6단계 미구현 | 2026-10-17 |
| [ex-db-migration](roadmap/ex-db-migration.md) · [배포 런북](roadmap/ex-db-migration-deploy-runbook.md) · [데이터 가이드](roadmap/ex-db-migration-data-guide.md) · [리셋 전 캡처](roadmap/ex-db-migration-before-capture.md) | DB 리셋 + TypeORM 마이그레이션 도입 | 완료 | 2026-08-19 |
| [ops-companion-design](roadmap/ops-companion-design.md) | RN 운영 앱 설계 · 결정 · Phase 표(§9) | 완료(Phase 0~8) | 2026-09-28 |
| [ex-payment-concurrency](roadmap/ex-payment-concurrency.md) | verify ∥ 웹훅 경합 재현 테스트 + 운영 측정 | 완료 | 2026-09-29 |
| [ex-a11y-bundle](roadmap/ex-a11y-bundle.md) | Dynamic import 번들 비교 + 접근성 수정·재측정 | 완료 | 2026-09-29 |
| [ex-security-api-boundary](roadmap/ex-security-api-boundary.md) · [ex-security-api-surface](roadmap/ex-security-api-surface.md) | 화면 밖 API 경계 재점검 — 변조 경로 재현 → 실패 테스트 → 수정, 점검 분모 | 완료·운영 배포 | 2026-12-02 |
| [ex-frontend-e2e](roadmap/ex-frontend-e2e.md) | Playwright 결제 동선 E2E 8건 + CI job | 완료(PR #85 머지) — **문서 맨 위 상태 줄은 머지 전 시점** | 2026-10-21 |
| [ex-mcp-practice](roadmap/ex-mcp-practice.md) | 어시스턴트 도구 6개를 MCP 서버로 노출 | 완료·운영 배포 | 2026-12-02 |
| [ex-mcp-oauth](roadmap/ex-mcp-oauth.md) | MCP OAuth 2.1 — 우리 백엔드가 인가 서버, Next 동의 화면 | 완료·운영 켬 | 2026-12-02 |

### 5-3. 학습 노트 · 블로그 · 포트폴리오

| 문서 | 내용 | 갱신 |
|---|---|---|
| [learning/ai-assistant](learning/ai-assistant/README.md) | AI 어시스턴트를 LLM 입문자 관점에서 다시 풀이 | 2026-09-13 |
| [learning/ops-companion](learning/ops-companion/README.md) | RN 운영 앱 코드 해설 9편 + 인프라 이야기 + 외부 배포 부록 | 2026-09-28 |
| [learning/sentry](learning/sentry/01-silent-api-failure.md) | 프론트 Sentry 가 API 장애를 못 잡던 문제를 고친 과정 | 2026-09-29 |
| [learning/oauth](learning/oauth/README.md) | refresh 재사용 감지 → OAuth 2.1 단계별 노트 | 2026-12-02 |
| [learning/nginx](learning/nginx/claude-web-study-prompt.md) | nginx 도입 과정 학습용 프롬프트 | 2026-09-13 |
| [blog/sentry-axios-silent-failure](blog/sentry-axios-silent-failure.md) | 위 Sentry 사례의 외부 독자용 글 | 2026-09-16 |
| [portfolio/admin-ai-semantic-search](portfolio/admin-ai-semantic-search.md) | 의미 검색 포트폴리오 요약 | 2026-10-14 |

### 5-4. 참고 — 하위 기록 · 측정 원본

- **의미 검색 하위 기록**(본문은 [ex-ai-vector-search](roadmap/ex-ai-vector-search.md)): 단계별 [1](roadmap/ex-ai-vector-search-phase1.md) · [2](roadmap/ex-ai-vector-search-phase2.md) · [3](roadmap/ex-ai-vector-search-phase3.md) · [4](roadmap/ex-ai-vector-search-phase4.md), 엣지케이스 [1·2단계](roadmap/ex-ai-vector-search-edgecases.md) · [3단계](roadmap/ex-ai-vector-search-phase3-edgecases.md), 수동 검증 [리뷰 API](roadmap/ex-ai-vector-search-manual-test.md) · [리뷰 화면](roadmap/ex-ai-vector-search-phase3-manual-test.md) · [문의 화면](roadmap/ex-ai-vector-search-phase4-manual-test.md), [채팅 생성 오류 진단](roadmap/ex-ai-vector-search-stream-errors.md), [포트폴리오 준비·사람 검토](roadmap/ex-ai-vector-search-portfolio-ready.md), [영상 시연](roadmap/ex-ai-vector-search-portfolio-demo.md), [인수인계(2026-10-14 시점)](roadmap/ex-ai-vector-search-handoff-2026-10-14.md).
- **측정 원본 JSON**: [`roadmap/a11y/`](roadmap/a11y/)(axe·키보드·모달 전/후 — ex-a11y-bundle) · [`roadmap/ai-chat/`](roadmap/ai-chat/)(번들·첫 응답·중지·키보드 등 전/후 — 04) · [`backend/eval/results/`](../backend/eval/results/)(AI 어시스턴트 eval) · [`backend/eval/search/`](../backend/eval/search/)(의미 검색 평가).
- **확인 스크립트 안내**: [scripts/probe](../scripts/probe/README.md) · [shared](../shared/README.md) · [mocks](../mocks/README.md).

## 6. 옛 문서·보관 — 현재 상태 판단에 쓰지 않는다

`docs/` 바로 아래 파일들은 2026-03~06 에 쓴 것으로, 그 뒤 구조가 크게 바뀌었다(라우트 그룹 `(main)/(seller)/(admin)`, nginx/HTTPS, TypeORM 마이그레이션, 콘솔 셸). **설계 변천을 볼 때만** 참고한다. 링크 일부는 이미 없는 파일을 가리킨다.

| 묶음 | 파일 | 성격 |
|---|---|---|
| 초기 설계 | `frontend-architecture.md.md` · `MVP_Checklist.md` · `CSP_SECURITY_GUIDE.md` · `SECURITY_RECOMMENDATIONS.md` · `Modify-proxy.md` · `deploy-issues.md` · `My_Environment.md` · `Frontend_optimization.md` | 2026-03~06 시점 설계·기록 |
| 관리자 대시보드 설계 | `Design_Dashboard.md` · `Design_Dashboard_Handoff_{1,2,3}.md` · `Design_Dashboard_log{,2}.md` · `Dashboard_Graph_Explanation_{1,2,3}.md` | 2026-04~05 대시보드 설계·대화 로그 |
| 대화·질의 기록 | `chat/` · `AWS_Security_group.md` | AI 와 나눈 대화를 옮긴 것 |
| 원본 덤프 | `ERRORS.md`(에러 로그) · `SOLUTION.md`(상품 데이터 행) | 해설 없음 |
| 포트폴리오 옛 판 | `portfolio/*.png` · `portfolio/portfolio_1{0,1}_updated.md` · `ppt/` · `sangmoon_portfolio.pdf` · `Resume_Analysis.md` | 2026-04~05 판. 최신 원고는 저장소 밖 |
| 이 프로젝트와 무관 | `My.md`(GitHub 프로필 소개) · `My_projects.md` · `additinal_project.md`(다른 프로젝트) · `Recruitment .md`(채용 공고 원문) | 분석 대상 아님 |
| 보관본 | [history/README-2026-06-14.md](history/README-2026-06-14.md) | 옛 루트 README — 스택 선택 이유·EC2 선정 |

`learning/Dashboard.md` 는 빈 파일이다.

## 7. 분석할 때 걸리기 쉬운 점

- **"완료"는 문서 날짜 기준이다.** 상단 상태 줄이 갱신되지 않은 문서가 있다(예: `ex-frontend-e2e.md` 는 "브랜치" 로 적혀 있지만 PR #85 로 머지됐다). 현재 상태는 CLAUDE.md §5 로 교차 확인한다.
- **main 에 있다 ≠ 운영에 있다.** 프론트는 main 머지 즉시 Vercel 에 배포되지만 **백엔드는 수동 배포**다. 운영 반영 여부는 각 문서의 "운영 배포" 기록(커밋 SHA)을 본다.
- **미구현을 구현으로 읽지 않는다.** [roadmap README](roadmap/README.md) "이력서 뒤 후보" 표와 CLAUDE.md §5 "stub / 미완" 은 아직 없는 기능이다.
- **수치는 측정 시점·데이터에 묶여 있다.** 개발·운영 DB 에는 시드 데이터가 섞여 있고, 문서의 수치는 각자 적힌 측정 조건에서만 성립한다.
- **기능 흐름을 따라갈 때**는 CLAUDE.md §8(기능별 진입점) 에서 시작한다 — 이름만으로 찾기 어려운 위치(BFF 인증 라우트, 이벤트 → 리스너, 캐시 무효화 4곳 등)가 모여 있다.
