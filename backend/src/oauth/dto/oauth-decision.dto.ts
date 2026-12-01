import { IsBoolean } from 'class-validator';
import { Transform } from 'class-transformer';
import type { OAuthConsentDecisionRequest } from '@shopping-mall/shared';

/**
 * POST /oauth/requests/:id/decision — 허용(true)·거절(false) 하나만 받는다(전역 forbidNonWhitelisted: 다른 키는 400).
 *
 * ⚠ `@Transform` 으로 **변환 전 원래 값**을 돌려준다. 전역 ValidationPipe 의 `enableImplicitConversion` 은 타입이 boolean 인 필드를
 * `Boolean(값)` 으로 바꾸는데, 그러면 문자열 `"false"` 가 `true` 가 된다 — **거절하려던 요청이 허용으로 처리돼 인가 코드가 나갔다**(e2e 실측, 커밋 전).
 * 원래 값을 그대로 두면 `@IsBoolean` 이 진짜 boolean 이 아닌 것(문자열·숫자)을 400 으로 거절한다.
 */
export class OAuthDecisionDto implements OAuthConsentDecisionRequest {
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  approve: boolean;
}
