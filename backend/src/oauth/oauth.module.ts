import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtModule } from '@nestjs/jwt';
import { AuditModule } from '../audit/audit.module';
import { UserModel } from '../user/entity/user.entity';
import { OAuthClientEntity } from './entity/oauth-client.entity';
import { OAuthRefreshTokenEntity } from './entity/oauth-refresh-token.entity';
import { McpOAuthConfig } from './oauth.config';
import { OAuthClientsStore } from './oauth-clients.store';
import { McpOAuthProvider } from './mcp-oauth.provider';
import { SessionsRevokedListener } from './listeners/sessions-revoked.listener';
import { OAuthConsentController } from './oauth-consent.controller';
import { AuthModule } from '../auth/auth.module';

/**
 * MCP OAuth 2.1 인가 서버(docs/roadmap/ex-mcp-oauth.md).
 * - 동의 API(`/v1/oauth/requests/*`, 3단계)는 항상 있다 — 대기 요청이 없으면 404 라 플래그와 무관하게 안전하다.
 * - SDK 라우터(`/authorize`·`/token`·메타데이터…)는 `MCP_OAUTH_ENABLED=true` 일 때만 main.ts 가 붙인다(oauth-router.ts).
 * - MCP 라우트의 OAuth 토큰 전환은 4단계.
 * JwtModule 은 기본 비밀키 없이 등록한다: 서명·검증마다 MCP 전용 키(McpOAuthConfig.accessSecret)를 명시한다(D5).
 */
@Module({
  imports: [TypeOrmModule.forFeature([OAuthClientEntity, OAuthRefreshTokenEntity, UserModel]), JwtModule.register({}), AuditModule, AuthModule],
  controllers: [OAuthConsentController],
  providers: [McpOAuthConfig, OAuthClientsStore, McpOAuthProvider, SessionsRevokedListener],
  exports: [McpOAuthConfig, McpOAuthProvider],
})
export class OAuthModule {}
