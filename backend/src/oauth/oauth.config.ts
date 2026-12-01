import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Claude Code 의 Client ID Metadata Document(1단계 실측). 허용 목록 기본값(D6). */
export const CLAUDE_CODE_CIMD_URL = 'https://claude.ai/oauth/claude-code-client-metadata';

/**
 * MCP OAuth 설정(docs/roadmap/ex-mcp-oauth.md §4). 요청 시점에 읽는다 — ConfigModule 의 .env 로드 순서와 무관하게.
 *
 * issuer 는 `URL.href` 로 정규화한다 → 끝에 `/` 가 붙는다(`https://api.ansmoon.dev/`). SDK 가 메타데이터의 issuer 를 이 형태로 내므로
 * access token 의 `iss` 도 정확히 같은 문자열이어야 한다(1단계 발견).
 */
@Injectable()
export class McpOAuthConfig {
  /** 회전된 refresh 가 이 시간 안에 다시 오면 가족을 폐기하지 않고 거절만(0단계 웹과 같은 정책) */
  static readonly REUSE_GRACE_MS = 10_000;
  static readonly ACCESS_TTL_SECONDS = 900; // 15분 — 웹 access 와 같다(D5)
  static readonly REFRESH_TTL_SECONDS = 30 * 86400; // 개별 30일
  static readonly FAMILY_TTL_SECONDS = 90 * 86400; // 가족 절대 90일(D7)
  static readonly CODE_TTL_SECONDS = 300; // 인가 코드 5분(D8)
  static readonly USED_CODE_TTL_SECONDS = 3600; // 쓴 코드 → 가족 기록, 코드 수명보다 길게(D8)
  static readonly REQUEST_TTL_SECONDS = 600; // 동의 대기 요청 10분
  static readonly SCOPE = 'mcp:read';

  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return this.config.get<string>('MCP_OAUTH_ENABLED') === 'true';
  }

  get issuer(): string {
    const port = this.config.get<string>('PORT') ?? '4000';
    return new URL(this.config.get<string>('MCP_OAUTH_ISSUER') ?? `http://localhost:${port}`).href;
  }

  /** audience — MCP 엔드포인트의 정규 URL. 토큰의 `aud` 와 클라이언트가 보내는 `resource` 가 이것과 같아야 한다 */
  get resource(): string {
    return new URL('v1/admin/mcp', this.issuer).href;
  }

  /**
   * SDK 엔드포인트별 레이트리밋 배수(기본 1 = SDK 기본값 그대로: 인가 100/15분 · 토큰 50/15분 · 등록 20/시간 · 폐기 50/15분, IP 기준).
   * CI 처럼 한 IP 에서 e2e 가 몰리는 환경에서만 높인다 — 전역 THROTTLE_LIMIT 과 같은 방식.
   */
  get rateLimitScale(): number {
    const scale = Number(this.config.get<string>('MCP_OAUTH_RATE_LIMIT_SCALE') ?? 1);
    return Number.isFinite(scale) && scale >= 1 ? scale : 1;
  }

  get frontendUrl(): string {
    return (this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  /** CIMD 로 받을 client_id URL 목록 — 이 밖의 URL 은 가져오지도 않는다(SSRF 표면 없음) */
  get cimdClients(): string[] {
    return (this.config.get<string>('MCP_OAUTH_CIMD_CLIENTS') ?? CLAUDE_CODE_CIMD_URL)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /**
   * MCP access 전용 비밀키(D5). 웹 JWT 키와 **달라야** 한다 — 같으면 서명이 통과해 "웹 토큰 ↔ MCP 토큰" 경계가
   * `aud`·`typ` 검사 하나에만 기대게 된다(키가 다르면 구조적으로 무효).
   */
  get accessSecret(): string {
    const secret = this.config.get<string>('MCP_OAUTH_ACCESS_SECRET');
    if (!secret || secret.length < 32) throw new Error('MCP_OAUTH_ACCESS_SECRET(32자 이상)이 필요하다');
    if (secret === this.config.get<string>('JWT_SECRET') || secret === this.config.get<string>('JWT_REFRESH_SECRET')) {
      throw new Error('MCP_OAUTH_ACCESS_SECRET 은 웹 JWT 비밀키와 달라야 한다');
    }
    return secret;
  }
}
