import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OAuthConsentController } from './oauth-consent.controller';
import type { McpOAuthProvider, PendingAuthorization } from './mcp-oauth.provider';
import { Role } from '../user/entity/role.entity';
import { currentOAuthRequestContext } from './oauth-request-context';

const ID = 'a'.repeat(43);
const pending: PendingAuthorization = {
  clientId: 'https://claude.ai/oauth/claude-code-client-metadata',
  clientName: 'Claude Code',
  verifiedHost: 'claude.ai',
  redirectUri: 'http://localhost:43912/callback',
  codeChallenge: 'c',
  state: 's',
  scopes: ['mcp:read'],
  resource: 'https://api.example.test/v1/admin/mcp',
  createdAt: Date.parse('2026-12-01T00:00:00Z'),
};

describe('OAuthConsentController (D9)', () => {
  let provider: jest.Mocked<Pick<McpOAuthProvider, 'getPendingAuthorization' | 'approveAuthorization' | 'denyAuthorization'>>;
  let controller: OAuthConsentController;

  beforeEach(() => {
    provider = {
      getPendingAuthorization: jest.fn().mockResolvedValue(pending),
      approveAuthorization: jest.fn().mockResolvedValue('http://localhost:43912/callback?code=x&state=s'),
      denyAuthorization: jest.fn().mockResolvedValue('http://localhost:43912/callback?error=access_denied&state=s'),
    };
    controller = new OAuthConsentController(provider as unknown as McpOAuthProvider);
  });

  describe('GET /oauth/requests/:id', () => {
    it('관리자: 확인된 출처·자칭 이름을 나눠 주고, 코드가 갈 곳은 호스트만(루프백), 만료는 생성 + 10분', async () => {
      const view = await controller.getRequest(ID, [Role.ADMIN], false);
      expect(view).toEqual({
        client: { claimedName: 'Claude Code', verifiedHost: 'claude.ai' },
        redirectHost: 'localhost:43912',
        scopes: [{ name: 'mcp:read', description: expect.stringContaining('읽기 전용') }],
        expiresAt: '2026-12-01T00:10:00.000Z',
        canApprove: true,
        blockedReason: null,
      });
    });

    it('구매자·데모 관리자: 내용은 보되 허용 불가와 그 이유', async () => {
      expect(await controller.getRequest(ID, [Role.BUYER], false)).toMatchObject({ canApprove: false, blockedReason: 'not_admin' });
      expect(await controller.getRequest(ID, [Role.ADMIN], true)).toMatchObject({ canApprove: false, blockedReason: 'demo' });
    });

    it('만료·처리된 요청 → 404 / id 형식이 아니면 저장소를 묻지도 않고 404', async () => {
      provider.getPendingAuthorization.mockResolvedValueOnce(null);
      await expect(controller.getRequest(ID, [Role.ADMIN], false)).rejects.toBeInstanceOf(NotFoundException);
      provider.getPendingAuthorization.mockClear();
      for (const bad of ['short', `${'a'.repeat(42)}!`, '../../etc', 'a'.repeat(44)]) {
        await expect(controller.getRequest(bad, [Role.ADMIN], false)).rejects.toBeInstanceOf(NotFoundException);
      }
      expect(provider.getPendingAuthorization).not.toHaveBeenCalled();
    });
  });

  describe('POST /oauth/requests/:id/decision', () => {
    it('관리자 허용 → 코드가 붙은 루프백 주소, 허용한 사람의 id 로 발급', async () => {
      await expect(controller.decide(ID, { approve: true }, 7, [Role.ADMIN], false)).resolves.toEqual({ redirectUrl: expect.stringContaining('code=') });
      expect(provider.approveAuthorization).toHaveBeenCalledWith(ID, 7);
    });

    it('결정은 요청의 IP·UA 문맥 안에서 부른다 — 감사 로그 "누가 어디서 허용했나"(실측: 빠졌을 때 unknown)', async () => {
      let seen: unknown;
      provider.approveAuthorization.mockImplementationOnce(async () => {
        seen = currentOAuthRequestContext();
        return 'http://localhost:43912/callback?code=x';
      });
      await controller.decide(ID, { approve: true }, 7, [Role.ADMIN], false, '203.0.113.9', 'claude-test-ua');
      expect(seen).toEqual({ ipAddress: '203.0.113.9', userAgent: 'claude-test-ua' });
    });

    it('구매자·데모 관리자의 허용 → 403, 대기 요청은 건드리지 않는다', async () => {
      await expect(controller.decide(ID, { approve: true }, 7, [Role.BUYER], false)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(controller.decide(ID, { approve: true }, 7, [Role.ADMIN], true)).rejects.toBeInstanceOf(ForbiddenException);
      expect(provider.approveAuthorization).not.toHaveBeenCalled();
      expect(provider.denyAuthorization).not.toHaveBeenCalled();
    });

    it('거절은 로그인한 누구나 — access_denied 로 돌려보낸다(클라이언트가 기다리기를 멈춘다)', async () => {
      await expect(controller.decide(ID, { approve: false }, 7, [Role.BUYER], false)).resolves.toEqual({ redirectUrl: expect.stringContaining('error=access_denied') });
      expect(provider.approveAuthorization).not.toHaveBeenCalled();
    });

    it('이미 처리됐거나 만료 → 404', async () => {
      provider.approveAuthorization.mockResolvedValueOnce(null);
      await expect(controller.decide(ID, { approve: true }, 7, [Role.ADMIN], false)).rejects.toBeInstanceOf(NotFoundException);
      await expect(controller.decide('bad', { approve: false }, 7, [Role.ADMIN], false)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
