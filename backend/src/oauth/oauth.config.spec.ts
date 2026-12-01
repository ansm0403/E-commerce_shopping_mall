import { ConfigService } from '@nestjs/config';
import { McpOAuthConfig, CLAUDE_CODE_CIMD_URL } from './oauth.config';
import { isLoopbackRedirect } from './oauth-clients.store';

/**
 * CI 에서 도는 단위 테스트 — 저장소가 필요 없는 규칙만. 저장소가 얽힌 규칙은 mcp-oauth.provider.integration.spec.ts(진짜 Postgres·Redis).
 */
const configOf = (env: Record<string, string | undefined>) =>
  new McpOAuthConfig({ get: (key: string) => env[key] } as unknown as ConfigService);

describe('McpOAuthConfig', () => {
  it('issuer 는 URL.href 로 정규화(끝에 /) — 토큰 iss 와 메타데이터 issuer 가 같은 문자열이어야 한다', () => {
    const c = configOf({ MCP_OAUTH_ISSUER: 'https://api.ansmoon.dev' });
    expect(c.issuer).toBe('https://api.ansmoon.dev/');
    expect(c.resource).toBe('https://api.ansmoon.dev/v1/admin/mcp');
  });

  it('issuer 미설정이면 로컬 PORT', () => {
    expect(configOf({ PORT: '4000' }).resource).toBe('http://localhost:4000/v1/admin/mcp');
  });

  it('access 비밀키: 없거나 짧으면 / 웹 JWT 키와 같으면 거절(D5 — 키가 달라야 웹 토큰과 구조적으로 갈린다)', () => {
    const long = 'a'.repeat(40);
    expect(() => configOf({}).accessSecret).toThrow(/32자/);
    expect(() => configOf({ MCP_OAUTH_ACCESS_SECRET: 'short' }).accessSecret).toThrow(/32자/);
    expect(() => configOf({ MCP_OAUTH_ACCESS_SECRET: long, JWT_SECRET: long }).accessSecret).toThrow(/달라야/);
    expect(() => configOf({ MCP_OAUTH_ACCESS_SECRET: long, JWT_REFRESH_SECRET: long }).accessSecret).toThrow(/달라야/);
    expect(configOf({ MCP_OAUTH_ACCESS_SECRET: long, JWT_SECRET: 'b'.repeat(40) }).accessSecret).toBe(long);
  });

  it('CIMD 허용 목록 기본값은 Claude Code 하나, env 로 쉼표 구분', () => {
    expect(configOf({}).cimdClients).toEqual([CLAUDE_CODE_CIMD_URL]);
    expect(configOf({ MCP_OAUTH_CIMD_CLIENTS: ' https://a.example/c , https://b.example/c ' }).cimdClients).toEqual(['https://a.example/c', 'https://b.example/c']);
  });
});

describe('isLoopbackRedirect (D6)', () => {
  it.each([
    ['http://localhost:46081/callback', true], // Claude Code DCR(1단계 실측)
    ['http://localhost/callback', true], // Claude Code CIMD 문서(포트 없음)
    ['http://127.0.0.1:8080/cb', true],
    ['http://[::1]:9000/cb', true],
    ['https://localhost/cb', false], // 루프백은 http — TLS 인증서를 줄 수 없다
    ['http://localhost.evil.example/cb', false], // 호스트 위장
    ['http://evil.example/cb', false],
    ['http://localhost/cb#frag', false],
    ['myapp://callback', false],
    ['not a url', false],
  ])('%s → %s', (uri, expected) => {
    expect(isLoopbackRedirect(uri)).toBe(expected);
  });
});
