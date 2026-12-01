# 00. Refresh Token 재사용 감지 — 죽어 있던 분기를 살리고, 오탐과 타협하기

> MCP OAuth 학습 트랙 0단계(`docs/roadmap/ex-mcp-oauth.md` §5). 2026-12-01.
> OAuth 로 넘어가기 전에, 이미 만든 웹 로그인의 refresh 회전을 OAuth 의 눈으로 다시 읽고 고친다.
> 2단계(MCP 용 refresh "가족" 회전, 결정 D7)가 같은 패턴을 다시 쓴다.

## 1. 한 장 요약

| | 전 | 후 |
|---|---|---|
| 회전된 refresh 를 다시 보내면 | 401 (그뿐) | 401 + **그 사용자 세션 전부 폐기**(refresh 전부 · 이미 나간 access 도 즉시) + 감사 로그 `token_reuse_detected` |
| 같은 refresh 동시 5건 | **5건 모두 새 토큰**(세션이 갈라짐) | 1건만 새 토큰 |
| 회전 직후 10초 안의 재전송 | 401 | 401 만(폐기 없음) + 감사 로그 `token_reuse_within_grace` |
| 로그아웃·비번 변경으로 폐기된 토큰 | 401 | 401 (재사용으로 세지 않음) |
| refresh 장부 | DB + Redis 이중 | **DB 하나** |

바뀐 코드: [`auth.service.ts`](../../../backend/src/auth/auth.service.ts) `refresh()`(432행~) · `rejectRevokedRefresh()`(514행~) · [`redis.service.ts`](../../../backend/src/intrastructure/redis/redis.service.ts)(refresh 메서드 5개 삭제).
확인: e2e [`refresh-reuse.e2e.spec.ts`](../../../backend-e2e/src/security/refresh-reuse.e2e.spec.ts) · 단위 [`auth.service.spec.ts`](../../../backend/src/auth/auth.service.spec.ts) `describe('refresh')` · 브라우저 [`scripts/auth-session/verify-multitab-refresh.mjs`](../../../scripts/auth-session/verify-multitab-refresh.mjs).

## 2. 개념 — 회전과 재사용 감지가 막는 것

**refresh 토큰**은 오래 산다(우리는 7일). access(15분)가 만료될 때마다 새 access 를 받는 데 쓴다.
훔치면 7일 동안 계속 access 를 뽑을 수 있다는 뜻이다.

**회전(rotation)**: refresh 를 쓸 때마다 그것을 버리고 새 refresh 를 준다. 토큰 하나는 **한 번만** 쓰인다.

```
로그인 → T0
15분 뒤  T0 → (T0 폐기) → T1
15분 뒤  T1 → (T1 폐기) → T2 ...
```

회전만으로는 부족하다. 공격자가 T0 을 복사해 갔다면, 그 뒤 **둘 중 나중에 쓰는 쪽은 반드시 "이미 회전된 T0"을 내민다.**

| 먼저 쓴 쪽 | 나중에 T0 을 내미는 쪽 |
|---|---|
| 진짜 사용자 → T1 | 공격자 |
| 공격자 → T1′ | 진짜 사용자 |

서버는 둘을 구별할 수 없다. 그래서 정답은 **그 사용자의 세션을 전부 끊는 것** — 두 번째 줄에서 공격자가 받은 T1′ 은 이렇게 해야만 죽는다.
이것이 **재사용 감지(reuse detection)** 이고, OAuth 2.1 이 public client 의 refresh 에 요구하는 "회전 + 감지"다(RFC 9700 §4.14.2).

> **스스로 답해 볼 질문 — "전 세션 폐기"는 누구를 더 불편하게 하나?**
> 진짜 사용자는 다시 로그인하면 끝이다. 공격자는 비밀번호가 없으니 세션을 영영 잃는다. 이 비용의 비대칭 덕분에 감지가 조금 과민해도 받아들일 수 있다.
> 단, 감지의 결과가 "재로그인"보다 무거워지면(계정 잠금 등) 계산이 바뀐다 — e2e 마지막 단언이 "감지는 계정을 잠그지 않는다"인 이유.

## 3. 결함 — 감지 분기가 실행될 수 없었다

수정 전 `refresh()` 의 순서:

```ts
// ① Redis 에 refresh:<uid>:<tokenId> 가 있나? 없으면 일반 401
const isValid = await this.redisService.isRefreshTokenValid(payload.sub, payload.tokenId);
if (!isValid) throw new UnauthorizedException('만료되거나 무효화된 토큰입니다.');

// ② DB 행이 폐기됐나? → 전 세션 폐기 + 감사 로그   ← 여기 도달 불가
if (!storedToken || storedToken.isRevoked) { await this.revokeAllUserTokens(...); ... }
```

회전할 때 `revokeRefreshToken()` 이 **DB 폐기와 Redis 키 삭제를 같이** 했다. 그래서 회전된 토큰은 언제나 ①에서 끝났다.
②가 실행되려면 "Redis 에는 살아 있고 DB 에는 폐기됨"이어야 하는데, 이 상태는 운영에서 생기지 않는다.

**같은 사실(이 토큰이 살아 있나)을 두 장부에 적으면, 둘이 어긋나지 않는 한 뒤쪽 장부의 분기는 영영 안 돈다.**
Redis 쪽은 "빠른 검증용"이라는 이름이었지만, 바로 뒤에 어차피 DB 를 조회했으므로 속도 이득도 없었다.

> **스스로 답해 볼 질문 — 단위 테스트는 왜 이 결함을 못 잡았나?**
> 옛 단위 테스트는 `isRefreshTokenValid → true` 와 DB 행 `isRevoked: true` 를 **동시에** 가짜로 만들었다.
> 가짜 객체는 현실에서 불가능한 상태도 만들 수 있다. 테스트는 그 상태에서 분기가 도는 것만 확인했고, "두 저장소는 함께 움직인다"는 사실은 진짜 Redis·DB 를 같이 쓰는 e2e 에서만 드러난다.
> (`ex-security-api-boundary.md` §2 의 "단위 테스트가 놓친 사례"가 바로 이것.)

## 4. 실패 테스트 먼저

[`refresh-reuse.e2e.spec.ts`](../../../backend-e2e/src/security/refresh-reuse.e2e.spec.ts) — 한 사용자가 웹(쿠키)·모바일(본문) 두 세션을 갖고, 웹 토큰을 회전한 뒤 옛 토큰을 다시 보낸다.

| 단언 | 수정 전 | 수정 후 |
|---|---|---|
| 정상 회전 → 201, 정상 사슬 A→B→C 는 감지 안 됨 | ✅ | ✅ |
| 회전된 옛 토큰 재사용 → 401 | ✅ | ✅ |
| 감사 로그 `token_reuse_detected` 1행 | ❌ 0행 | ✅ |
| 같은 사슬의 후속 토큰 → 401 | ❌ 201 | ✅ |
| 다른 기기 refresh → 401 | ❌ 201 | ✅ |
| 다른 기기 access → 즉시 401 | ❌ 200 | ✅ |
| 재로그인은 정상 | ✅ | ✅ |
| 같은 쿠키 동시 5건 → 201 은 1건 | ❌ 단독 실행 5/5 가 201, 전체 실행 3번 중 2번 실패 | ✅ |

"재사용 → 401" 이 원래 통과했다는 점이 핵심이다. **겉으로는 동작하는 것처럼 보였다.** 무엇이 일어나야 하는지(전 세션 폐기)를 단언해야 결함이 보인다.

마지막 줄은 계획에 없던 발견이다. 검사(①)와 폐기 사이의 틈 때문에, 같은 토큰을 동시에 보내면 모두 검사를 통과했다(TOCTOU — time of check to time of use).
공격자가 진짜 사용자와 **같은 순간에** 토큰을 쓰면 감지 없이 자기 몫을 챙기는 길이다. 감지를 살려도 이 틈이 남으면 우회된다.

## 5. 오탐 — 정상 사용자가 옛 토큰을 내미는 경우

감지를 살리면 정상 사용자가 "재사용자"로 몰릴 수 있다. 우리 시스템에서 옛 토큰이 다시 올 수 있는 길을 코드로 따졌다.

| 경로 | 막는 코드 | 옛 토큰이 오나 |
|---|---|---|
| 한 탭 안의 동시 401 | `axios-http-client.ts` 공유 `refreshPromise` — refresh 는 한 번만 나간다 | 안 온다 |
| 여러 탭 동시 갱신 | `service/auth-session.ts` `withSessionLock` — Web Locks 로 탭 간 직렬화. 뒤 탭은 락을 얻은 뒤 요청하는데, 그때 쿠키 저장소에는 앞 탭이 받은 새 쿠키가 이미 있다 | 안 온다(Web Locks 미지원 브라우저만 예외) |
| 응답 유실 | 서버는 회전했는데 브라우저가 Set-Cookie 를 못 받음(탭 닫힘·네트워크 끊김·노트북 덮음). 네트워크 오류는 로그아웃하지 않고 재시도한다 | **온다** |
| RN 앱 | `ops-companion/src/lib/api.ts` — 응답은 받았는데 `saveTokens` 전에 앱 종료 | 온다(드묾) |
| 경합의 패자 | (수정 후) 동시 요청 중 진 쪽은 "방금 회전된 토큰"을 내민 것과 같다 | 온다(밀리초 차이) |

## 6. 결정 — 유예 시간 10초 (A안)

| | A. 유예 시간 ✔ | B. 직전 토큰 1회 허용 | C. 유예 없음 |
|---|---|---|---|
| 회전 직후 N초 안에 옛 토큰 | 401 만(폐기 없음, 새 토큰 없음) | 후속 토큰이 아직 안 쓰였으면 새 쌍 재발급 | 즉시 전 세션 폐기 |
| 경합 패자(ms) | 흡수 | 흡수 | 본인 탭이 전 세션 폐기를 일으킨다 |
| 응답 유실 → 몇 초 안 재시도 | 401(수정 전과 같음) | 로그인 유지 | 전 세션 폐기 |
| 응답 유실 → 몇 시간 뒤 | 전 세션 폐기(드문 오탐) | 로그인 유지 | 전 세션 폐기 |
| 공격자에게 주는 것 | 없음 | 피해자가 쉬는 동안(후속 토큰이 아직 안 쓰인 동안, 최대 7일) 옛 토큰을 쓰면 **새 토큰** | 없음 |

- **B 를 버린 이유**: 훔친 토큰을 쓰기 가장 쉬운 때가 피해자가 쉬는 동안이다. B 는 바로 그때 감지를 면제하고 공격자에게 새 토큰까지 준다.
- **C 를 버린 이유**: 사용자 자신의 중복 요청(경합 패자)이 모든 기기 로그아웃을 일으킨다.
- **A**: 유예 안에서도 아무도 토큰을 받지 못하므로 공격자 이득이 없다. 오탐 비용은 수정 전 동작(401 → 재로그인)과 같다.
- **10초**: 경합 패자는 밀리초, 즉시 재시도는 수 초. Okta 의 기본 유예는 30초이지만 그쪽은 유예 안에서 **토큰을 준다** — 우리는 주지 않으므로 길게 둘 이유가 없다.
- 계획에는 "측정 후 결정"이라 적었지만, 운영 트래픽이 적어서 재사용 빈도를 재도 의미 있는 숫자가 나오지 않는다. 대신 유예 안 재전송을 `token_reuse_within_grace` 로 **기록**해 두어, 운영에서 나중에 셀 수 있게 했다.

## 7. 구현 — 네 가지

```ts
// ① DB 하나만 본다(Redis 검사 삭제)
const storedToken = await this.refreshTokenRepository.findOne({ where: { id: payload.tokenId, userId: payload.sub } });
if (!storedToken || storedToken.tokenHash !== this.hashToken(refreshToken)) throw 401;
if (storedToken.isRevoked) return this.rejectRevokedRefresh(storedToken, context);

// ② 원자적 회전 — "아직 안 쓴 행이면 쓴 것으로 표시"를 UPDATE 한 문장으로
const claimed = await this.refreshTokenRepository.update(
  { id: storedToken.id, userId: payload.sub, isRevoked: false },   // ← 이 조건이 경합의 승자를 하나로 만든다
  { isRevoked: true, revokedAt: now, lastUsedAt: now },
);
if (claimed.affected !== 1) return this.rejectRevokedRefresh({ ...storedToken, isRevoked: true, revokedAt: now, lastUsedAt: now }, context);
```

```ts
// ③ 회전으로 폐기된 것만 재사용으로 센다 · ④ 감지 시 revokeAllSessions
private async rejectRevokedRefresh(token, context): Promise<never> {
  if (!token.lastUsedAt) throw 401;                         // 로그아웃·비번 변경으로 폐기 → 재사용 아님
  if (sinceRotationMs < REFRESH_REUSE_GRACE_MS) { audit('token_reuse_within_grace'); throw 401; }
  await this.revokeAllSessions(token.userId);               // refresh 전부 + sessions-revoked-at(access 즉시 거절)
  audit('token_reuse_detected'); throw 401;
}
```

- **② 왜 UPDATE 한 문장인가**: "읽고 → 판단하고 → 쓰기"를 나누면 그 사이에 다른 요청이 끼어든다. 조건부 UPDATE 는 DB 가 행 잠금으로 한 번에 하나만 통과시키고, `affected` 로 내가 이겼는지 알려 준다. 별도의 락·트랜잭션 없이 경합을 끝내는 가장 작은 방법이다.
- **③ 왜 `lastUsedAt` 인가**: 이 값은 회전 때만 찍힌다(로그아웃·세션 해제·전 세션 폐기는 건드리지 않는다). 그래서 "폐기됐고 `lastUsedAt` 이 있다" = "회전됐다". 새 컬럼이 필요 없어 **마이그레이션 없이** 배포된다. 이게 없으면 비밀번호를 바꿀 때마다, 다른 기기가 옛 refresh 로 갱신을 시도하는 순간 "재사용 감지"가 감사 로그에 쌓인다.
- **④ 왜 `revokeAllUserTokens` 가 아니라 `revokeAllSessions` 인가**: 앞의 것은 refresh 만 죽인다. 공격자가 회전으로 막 받은 access 는 15분 동안 산다. 비밀번호 변경용으로 이미 만든 `sessions-revoked-at`(그 이전 발급 access 거절)을 같이 쓰면 즉시 끊긴다.

## 8. 확인

| 확인 | 결과 |
|---|---|
| 새 e2e(`refresh-reuse`) | 수정 전 9건 중 4~5 실패 → 수정 후 **9/9**, 3회 연속 |
| backend-e2e 전체(`src/backend` + `src/security`) | **15 스위트 115건 통과** |
| 단위(auth·redis·user) | 8 스위트 71건 통과 |
| 변이 확인 — 핵심 분기를 일부러 망가뜨림 | 4/4 검출: 감지 시 폐기 제거 · 원자 조건(`isRevoked: false`) 제거 · 회전/로그아웃 구분 제거 · 유예 0 |
| 다중 탭(운영 빌드 3100, 탭 2개 동시 새로고침) — Web Locks 있음 | 3/3: refresh 200·200, 재사용 기록 0, 두 탭 모두 로그인 유지 |
| 대조군 — `navigator.locks` 를 지움 | 3번 중 2번: 200·401, `token_reuse_within_grace` 1, **전 세션 폐기 0**, 그 브라우저는 로그아웃 |

대조군의 마지막 칸이 남는 비용이다. 유예 덕분에 다른 기기는 무사하지만, BFF(`app/api/auth/refresh/route.ts`)는 refresh 가 실패하면 공유 쿠키를 지우므로 그 브라우저는 로그아웃된다.
Web Locks 를 지원하지 않는 브라우저(Safari 15.4 이전 등)에만 해당한다. 수정 전에는 같은 상황에서 두 요청이 모두 성공해 세션이 갈라졌다 — **조용한 분기 대신 시끄러운 로그아웃**을 택한 셈이다.

`backend/src/auth/auth.integration.spec.ts`(진짜 DB 통합 스펙)는 이번 변경과 무관하게 원래 깨져 있다 — `AuditService` 에 `CommonService` 의존성이 추가됐는데 스펙 모듈이 제공하지 않는다(7건 모두 모듈 생성에서 실패). 이번 범위 밖으로 남긴다.

## 9. 배포 메모

- 백엔드만 바뀐다(프론트·앱 변경 없음, 마이그레이션 없음).
- 운영 Redis 에 남은 옛 `refresh:<uid>:<tokenId>` 키는 읽는 곳이 없어지고 TTL(7일)로 사라진다.
- 배포 직후부터 **배포 전에 회전된 토큰**이 다시 오면(브라우저에 옛 쿠키가 남은 경우 등) 감지가 동작한다. 의도한 동작이고, 결과는 재로그인이다.
- 운영 확인: 감사 로그 `action = 'TOKEN_REFRESH' AND success = false` 를 `metadata->>'reason'` 별로 센다(`token_reuse_within_grace` · `token_reuse_detected`).

## 10. OAuth 의 말로 다시 읽기

| 우리 코드 | OAuth / 표준의 이름 |
|---|---|
| `refresh_tokens` 행 하나 = 회전 사슬의 한 칸 | refresh token rotation |
| 감지 시 `revokeAllSessions(userId)` | 재사용 감지 시 폐기 — 표준은 "그 토큰 가족(family)"을 폐기. 웹은 사슬을 추적하지 않아 사용자 전체로 넓혔다 |
| 2단계에서 할 것 | MCP 용 `family_id` 로 사슬을 명시적으로 묶어, 감지 시 **그 클라이언트의 가족만** 폐기(D7) — 웹 세션까지 죽이지 않는다 |
| 유예 10초 | Okta "grace period" · Auth0 "reuse interval" |
| `token_reuse_detected` 감사 로그 | RFC 9700 이 권하는 "침해 신호" 기록 |

## 11. 스스로 답해 볼 질문 (답)

1. **단위 테스트는 왜 못 잡았나?** — §3. 가짜 객체가 운영에서 불가능한 상태를 만들었다.
2. **"전 세션 폐기"는 누구를 더 불편하게 하나?** — §2. 사용자는 재로그인, 공격자는 세션 상실. 비대칭이라 과민해도 된다.
3. **유예 안에서 새 토큰을 주면 무엇이 달라지나?** — 응답을 잃은 사용자는 로그인이 유지되지만, 유예 안에 재전송한 공격자도 토큰을 받는다. 유예의 길이가 곧 공격 창이 된다. 우리는 401 만 주므로 유예 길이가 보안에 영향을 주지 않는다.
4. **조건부 UPDATE 없이 감지만 살렸다면?** — 동시에 보낸 공격자와 사용자가 모두 새 토큰을 받고, 둘 다 "회전된 토큰 재사용"이 아니므로 감지도 안 된다. 감지와 원자적 회전은 한 세트다.
