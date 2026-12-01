import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * SDK 의 OAuth 핸들러는 provider 에 `req` 를 넘기지 않는다(authorize 의 `res` 만 넘긴다).
 * 감사 로그에 IP·UA 를 남기려고 요청 범위 저장소(AsyncLocalStorage)에 담아 둔다 — 같은 요청의 비동기 흐름 안에서만 보인다.
 * 미들웨어는 SDK 라우터 앞에 붙인다(4단계 mount).
 */
export interface OAuthRequestContext {
  ipAddress: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<OAuthRequestContext>();

export function oauthRequestContextMiddleware(req: Request, _res: Response, next: NextFunction): void {
  storage.run({ ipAddress: req.ip ?? 'unknown', userAgent: req.headers['user-agent'] }, next);
}

export function currentOAuthRequestContext(): OAuthRequestContext {
  return storage.getStore() ?? { ipAddress: 'unknown' };
}

/** 테스트·내부 호출용 — 주어진 문맥으로 fn 을 실행 */
export function runWithOAuthRequestContext<T>(ctx: OAuthRequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}
