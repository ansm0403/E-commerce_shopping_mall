import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { Express, NextFunction, Request, Response } from 'express';
import { createOAuthMetadata, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { McpOAuthConfig } from './oauth.config';
import { McpOAuthProvider } from './mcp-oauth.provider';
import { oauthRequestContextMiddleware } from './oauth-request-context';

const OAUTH_PATHS = /^\/(\.well-known\/oauth-|authorize|token|register|revoke)/;

/**
 * SDK `mcpAuthRouter`(메타데이터 2종 · /authorize · /token · /register · /revoke)를 앱 루트에 붙인다(D2).
 *
 * - `MCP_OAUTH_ENABLED=true` 일 때만. 꺼져 있으면 이 경로들은 Nest 의 404 그대로다.
 * - **`enableCors` 보다 먼저** 부른다(1단계 실측): 뒤에 붙이면 브라우저 출처(Inspector 등)의 메타데이터·/register·/token 이
 *   전역 CORS(`CORS_ORIGINS` 밖 = 에러)에 걸려 500. 이 엔드포인트들은 쿠키를 안 쓰고(PKCE · public client) SDK 가 스스로 cors() 를 건다.
 * - 메타데이터에 `client_id_metadata_document_supported: true` 를 더한다 — SDK 서버는 CIMD 를 모른다(D6).
 * - 앞에 요청 문맥 미들웨어: SDK 가 provider 에 req 를 안 줘서 감사 로그 IP 를 AsyncLocalStorage 로 넘긴다.
 * - 비밀키 검사를 부팅 때 한 번 한다 — 잘못된 설정이면 첫 토큰 요청이 아니라 배포 직후에 드러나게.
 */
export function mountMcpOAuth(app: INestApplication): void {
  const config = app.get(McpOAuthConfig);
  if (!config.enabled) return;
  void config.accessSecret; // 없거나 웹 키와 같으면 여기서 throw → 부팅 실패

  const expressApp = app.getHttpAdapter().getInstance() as Express;
  // SDK 기본값과 같은 창·한도에 배수만 곱한다(MCP_OAUTH_RATE_LIMIT_SCALE, 기본 1). 키는 req.ip — 운영은 TRUST_PROXY_HOPS=1 로 손님 IP(1단계 실측)
  const limit = (windowMs: number, max: number) => ({ rateLimit: { windowMs, max: max * config.rateLimitScale } });
  const options = {
    provider: app.get(McpOAuthProvider),
    issuerUrl: new URL(config.issuer),
    resourceServerUrl: new URL(config.resource),
    scopesSupported: [McpOAuthConfig.SCOPE],
    resourceName: 'Shopping mall admin tools',
    authorizationOptions: limit(15 * 60_000, 100),
    tokenOptions: limit(15 * 60_000, 50),
    clientRegistrationOptions: limit(60 * 60_000, 20),
    revocationOptions: limit(15 * 60_000, 50),
  };
  const metadata = { ...createOAuthMetadata(options), client_id_metadata_document_supported: true };

  expressApp.use((req: Request, res: Response, next: NextFunction) => (OAUTH_PATHS.test(req.path) ? oauthRequestContextMiddleware(req, res, next) : next()));
  expressApp.get('/.well-known/oauth-authorization-server', (_req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(metadata);
  });
  expressApp.use(mcpAuthRouter(options));

  new Logger('McpOAuth').log(`MCP OAuth 켜짐 — issuer=${config.issuer} resource=${config.resource} cimd=${config.cimdClients.join(',')}`);
}
