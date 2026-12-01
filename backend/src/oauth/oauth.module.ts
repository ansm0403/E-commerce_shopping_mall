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

/**
 * MCP OAuth 2.1 인가 서버(docs/roadmap/ex-mcp-oauth.md). 2단계 = 저장소·토큰만.
 * SDK 라우터 mount(main.ts)·동의 API(3단계)·MCP 가드 전환(4단계)은 아직 없다 — 이 모듈만으로는 외부에 열리는 엔드포인트가 없다.
 * JwtModule 은 기본 비밀키 없이 등록한다: 서명·검증마다 MCP 전용 키(McpOAuthConfig.accessSecret)를 명시한다(D5).
 */
@Module({
  imports: [TypeOrmModule.forFeature([OAuthClientEntity, OAuthRefreshTokenEntity, UserModel]), JwtModule.register({}), AuditModule],
  providers: [McpOAuthConfig, OAuthClientsStore, McpOAuthProvider, SessionsRevokedListener],
  exports: [McpOAuthConfig, McpOAuthProvider],
})
export class OAuthModule {}
