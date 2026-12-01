import { DemoPolicyService } from '../demo/demo-policy.service';
import { mockDemoPolicy } from '../demo/demo-policy.mock';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { UserModel } from '../user/entity/user.entity';
import { RefreshTokenEntity } from './entity/refresh-token.entity';
import { RoleEntity, Role } from '../user/entity/role.entity';
import { RedisService } from '../intrastructure/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { EmailService } from '../intrastructure/emailVerify/email.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SESSIONS_REVOKED_EVENT } from '../oauth/oauth.events';

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hashed-password'),
  compare: jest.fn(),
}));
import * as bcrypt from 'bcrypt';

// ─── Mock 팩토리 ───────────────────────────────────────────
const createMockRepository = () => ({
  findOne: jest.fn(),
  find: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  exists: jest.fn(),
});

const createMockRedisService = () => ({
  checkRateLimit: jest.fn(),
  getLoginAttempts: jest.fn(),
  incrementLoginAttempts: jest.fn(),
  resetLoginAttempts: jest.fn(),
  getLoginAttemptsRemainingTime: jest.fn(),
  storeEmailVerificationToken: jest.fn(),
  getEmailVerificationUserId: jest.fn(),
  setEmailVerificationCooldown: jest.fn(),
  getEmailVerificationCooldown: jest.fn(),
  addToBlacklist: jest.fn(),
  isBlacklisted: jest.fn(),
  setSessionsRevokedAt: jest.fn(),
  getSessionsRevokedAt: jest.fn(),
});

// ─── 공통 픽스처 ───────────────────────────────────────────
const mockContext = { ipAddress: '127.0.0.1', userAgent: 'jest-test' };

const mockBuyerRole: Partial<RoleEntity> = { id: 1, name: Role.BUYER };

const mockUser = {
  id: 1,
  email: 'test@example.com',
  password: 'hashed-password',
  nickName: 'testuser',
  phoneNumber: '01012345678',
  address: '서울시 강남구',
  isEmailVerified: true,
  roles: [mockBuyerRole],
};

// ─── 테스트 스위트 ─────────────────────────────────────────
describe('AuthService', () => {
  let service: AuthService;
  let usersRepository: ReturnType<typeof createMockRepository>;
  let refreshTokenRepository: ReturnType<typeof createMockRepository>;
  let roleRepository: ReturnType<typeof createMockRepository>;
  let jwtService: jest.Mocked<Pick<JwtService, 'sign' | 'verify' | 'decode'>>;
  let redisService: ReturnType<typeof createMockRedisService>;
  let auditService: { log: jest.Mock };
  let emailService: { sendVerificationEmail: jest.Mock };
  let events: { emitAsync: jest.Mock };

  beforeEach(async () => {
    usersRepository = createMockRepository();
    refreshTokenRepository = createMockRepository();
    roleRepository = createMockRepository();
    redisService = createMockRedisService();
    // register/login/verifyEmail 모두 진입 직후 IP rate limit을 확인한다.
    // 기본값을 통과로 두지 않으면 undefined가 반환돼 모든 테스트가 429로 끝난다.
    redisService.checkRateLimit.mockResolvedValue(true);
    auditService = { log: jest.fn().mockResolvedValue(undefined) };
    emailService = { sendVerificationEmail: jest.fn().mockResolvedValue({ success: true }) };
    events = { emitAsync: jest.fn().mockResolvedValue([]) };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock-jwt-token'),
      verify: jest.fn(),
      decode: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: DemoPolicyService, useValue: mockDemoPolicy() },
        AuthService,
        { provide: getRepositoryToken(UserModel), useValue: usersRepository },
        { provide: getRepositoryToken(RefreshTokenEntity), useValue: refreshTokenRepository },
        { provide: getRepositoryToken(RoleEntity), useValue: roleRepository },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockImplementation((key: string) => {
              const config: Record<string, string> = {
                JWT_SECRET: 'test-secret',
                JWT_REFRESH_SECRET: 'test-refresh-secret',
              };
              return config[key];
            }),
          },
        },
        { provide: RedisService, useValue: redisService },
        { provide: AuditService, useValue: auditService },
        { provide: EmailService, useValue: emailService },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  // generateTokens 가 필요한 테스트에서 공통 설정
  const setupTokenMocks = () => {
    refreshTokenRepository.save.mockResolvedValue({});
  };

  // ─── register ────────────────────────────────────────────
  describe('register', () => {
    const dto = {
      email: 'new@example.com',
      password: 'Password1!',
      nickName: 'newuser',
      phoneNumber: '01012345678',
      address: '서울시',
    };

    it('성공: 유저 생성 + BUYER 역할 자동 부여', async () => {
      usersRepository.exists.mockResolvedValue(false);
      usersRepository.create.mockReturnValue({ ...dto });
      roleRepository.findOne.mockResolvedValue(mockBuyerRole);
      usersRepository.save.mockResolvedValue({ id: 1, ...dto });
      redisService.storeEmailVerificationToken.mockResolvedValue(undefined);
      redisService.setEmailVerificationCooldown.mockResolvedValue(undefined);

      const result = await service.register(dto, mockContext);

      expect(result.message).toContain('회원가입이 완료');
      expect(result.emailSent).toBe(true);
      expect(redisService.setEmailVerificationCooldown).toHaveBeenCalledWith(1);
      // roles에 BUYER가 설정됐는지 확인
      const userPassedToSave = usersRepository.save.mock.calls[0][0];
      expect(userPassedToSave.roles).toContain(mockBuyerRole);
      expect(emailService.sendVerificationEmail).toHaveBeenCalledWith(expect.any(String), expect.any(String));
    });

    it('실패: 이메일 중복 → BadRequestException', async () => {
      usersRepository.exists.mockResolvedValue(true);

      await expect(service.register(dto, mockContext)).rejects.toThrow(BadRequestException);
      expect(usersRepository.save).not.toHaveBeenCalled();
    });

    /**
     * 회귀 방지 — 2026-09-19 운영: 네이버 SMTP 535 로 메일이 안 갔는데도 "이메일을 확인해주세요"
     * 응답 + 3분 쿨다운이 걸려, 사용자는 오지 않을 메일을 기다리고 재발송도 막혔다.
     */
    it('메일 발송 실패: 가입은 유지하되 emailSent=false, 쿨다운 미설정', async () => {
      usersRepository.exists.mockResolvedValue(false);
      usersRepository.create.mockReturnValue({ ...dto });
      roleRepository.findOne.mockResolvedValue(mockBuyerRole);
      usersRepository.save.mockResolvedValue({ id: 1, ...dto });
      emailService.sendVerificationEmail.mockResolvedValue({ success: false, error: '535' });

      const result = await service.register(dto, mockContext);

      expect(usersRepository.save).toHaveBeenCalled();
      expect(result.emailSent).toBe(false);
      expect(result.message).toContain('발송에 실패');
      expect(redisService.setEmailVerificationCooldown).not.toHaveBeenCalled();
    });
  });

  // ─── resendVerificationEmail ─────────────────────────────
  describe('resendVerificationEmail', () => {
    const unverifiedUser = { ...mockUser, isEmailVerified: false };

    beforeEach(() => {
      usersRepository.findOne.mockResolvedValue(unverifiedUser);
      redisService.getEmailVerificationCooldown.mockResolvedValue(0);
    });

    it('성공: 발송 후 쿨다운 설정', async () => {
      const result = await service.resendVerificationEmail(unverifiedUser.email, '127.0.0.1');

      expect(result.message).toContain('발송되었습니다');
      expect(redisService.setEmailVerificationCooldown).toHaveBeenCalledWith(unverifiedUser.id);
    });

    it('메일 발송 실패: 503 + 쿨다운 미설정 ("발송되었습니다"로 덮지 않는다)', async () => {
      emailService.sendVerificationEmail.mockResolvedValue({ success: false, error: '535' });

      await expect(
        service.resendVerificationEmail(unverifiedUser.email, '127.0.0.1'),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(redisService.setEmailVerificationCooldown).not.toHaveBeenCalled();
    });

    it('쿨다운 중: BadRequestException, 메일 미발송', async () => {
      redisService.getEmailVerificationCooldown.mockResolvedValue(120);

      await expect(
        service.resendVerificationEmail(unverifiedUser.email, '127.0.0.1'),
      ).rejects.toThrow(BadRequestException);
      expect(emailService.sendVerificationEmail).not.toHaveBeenCalled();
    });
  });

  // ─── login ───────────────────────────────────────────────
  describe('login', () => {
    const dto = { email: 'test@example.com', password: 'Password1!' };

    beforeEach(() => {
      redisService.checkRateLimit.mockResolvedValue(true);
      redisService.getLoginAttempts.mockResolvedValue(0);
      setupTokenMocks();
    });

    it('성공: accessToken / refreshToken / roles 반환', async () => {
      usersRepository.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      redisService.resetLoginAttempts.mockResolvedValue(undefined);

      const result = await service.login(dto, mockContext);

      expect(result.accessToken).toBe('mock-jwt-token');
      expect(result.refreshToken).toBe('mock-jwt-token');
      expect(result.user.roles).toContain(Role.BUYER);
    });

    /**
     * 회귀 방지 — access 토큰에 jti 가 없으면 같은 사용자·같은 초 발급 토큰이 문자열까지 같아진다.
     * 로그아웃 블랙리스트 키가 토큰 문자열이라, 직전에 로그아웃한 토큰과 겹치면 새 토큰이 401 이 된다
     * (2026-09-18 운영 검증 중 재현). refresh 는 tokenId(uuid) 가 이미 그 역할을 한다.
     */
    it('access 토큰 payload 에 발급마다 다른 jti 가 들어간다', async () => {
      usersRepository.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
      redisService.resetLoginAttempts.mockResolvedValue(undefined);

      await service.login(dto, mockContext);
      await service.login(dto, mockContext);

      const accessPayloads = jwtService.sign.mock.calls
        .map(([payload]) => payload)
        .filter((p) => p.type === 'access');

      expect(accessPayloads).toHaveLength(2);
      for (const payload of accessPayloads) {
        expect(payload.jti).toEqual(expect.any(String));
      }
      expect(accessPayloads[0].jti).not.toBe(accessPayloads[1].jti);
    });

    it('실패: 존재하지 않는 유저 → UnauthorizedException', async () => {
      usersRepository.findOne.mockResolvedValue(null);

      await expect(service.login(dto, mockContext)).rejects.toThrow(UnauthorizedException);
      expect(redisService.incrementLoginAttempts).toHaveBeenCalled();
    });

    it('실패: 비밀번호 불일치 → UnauthorizedException', async () => {
      usersRepository.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(service.login(dto, mockContext)).rejects.toThrow(UnauthorizedException);
      expect(redisService.incrementLoginAttempts).toHaveBeenCalled();
    });

    it('실패: 이메일 미인증 → ForbiddenException', async () => {
      usersRepository.findOne.mockResolvedValue({ ...mockUser, isEmailVerified: false });
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      await expect(service.login(dto, mockContext)).rejects.toThrow(ForbiddenException);
    });

    it('실패: IP Rate limit 초과 → HttpException 429', async () => {
      redisService.checkRateLimit.mockResolvedValue(false);

      await expect(service.login(dto, mockContext)).rejects.toThrow(HttpException);
    });

    it('실패: 계정 잠금 (5회 초과) → HttpException 429', async () => {
      redisService.getLoginAttempts.mockResolvedValue(5);
      redisService.getLoginAttemptsRemainingTime.mockResolvedValue(600);

      await expect(service.login(dto, mockContext)).rejects.toThrow(HttpException);
    });
  });

  // ─── verifyEmail ─────────────────────────────────────────
  describe('demo visit token claims', () => {
    beforeEach(() => {
      setupTokenMocks();
      redisService.getLoginAttempts.mockResolvedValue(0);
      usersRepository.findOne.mockResolvedValue({ ...mockUser, isDemo: true });
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    });
    it('issues a new visit per login and puts it into both tokens', async () => {
      const dto = { email: mockUser.email, password: 'password' };
      await service.login(dto, mockContext);
      await service.login(dto, mockContext);
      const payloads = jwtService.sign.mock.calls.map(([payload]) => payload);
      expect(payloads[0].demoSessionId).toMatch(/^[a-f0-9-]{36}$/);
      expect(payloads[0].demoSessionId).toBe(payloads[1].demoSessionId);
      expect(payloads[2].demoSessionId).toBe(payloads[3].demoSessionId);
      expect(payloads[0].demoSessionId).not.toBe(payloads[2].demoSessionId);
    });
    it('does not put demo visits into ordinary login tokens', async () => {
      usersRepository.findOne.mockResolvedValue(mockUser);
      await service.login({ email: mockUser.email, password: 'password' }, mockContext);
      expect(jwtService.sign.mock.calls.every(([payload]) => !payload.demoSessionId)).toBe(true);
    });
    it('preserves the visit through refresh token rotation', async () => {
      const demoSessionId = '894b0e52-98cc-4dc1-8d60-a876243a47f5';
      jwtService.verify.mockReturnValue({ sub: 1, email: mockUser.email, type: 'refresh', tokenId: 'test-token-uuid', demoSessionId });
      refreshTokenRepository.findOne.mockResolvedValue({ id: 'test-token-uuid', userId: 1, tokenHash: 'mock-hash', isRevoked: false, isPersistent: false });
      refreshTokenRepository.update.mockResolvedValue({ affected: 1 });
      jest.spyOn(service as any, 'hashToken').mockReturnValue('mock-hash');
      await service.refresh('some-refresh-token', mockContext);
      expect(jwtService.sign.mock.calls.map(([payload]) => payload.demoSessionId)).toEqual([demoSessionId, demoSessionId]);
    });
  });

  describe('verifyEmail', () => {
    it('성공: isEmailVerified = true 저장 + 토큰 반환', async () => {
      const unverifiedUser = { ...mockUser, isEmailVerified: false };
      redisService.getEmailVerificationUserId.mockResolvedValue(1);
      usersRepository.findOne.mockResolvedValue(unverifiedUser);
      usersRepository.save.mockResolvedValue({ ...unverifiedUser, isEmailVerified: true });
      setupTokenMocks();

      const result = await service.verifyEmail('valid-token', mockContext);

      expect(result.accessToken).toBeDefined();
      expect(usersRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ isEmailVerified: true }),
      );
    });

    it('실패: Redis에 토큰 없음 → BadRequestException', async () => {
      redisService.getEmailVerificationUserId.mockResolvedValue(null);

      await expect(service.verifyEmail('bad-token', mockContext)).rejects.toThrow(BadRequestException);
    });

    it('실패: 유저 없음 → BadRequestException', async () => {
      redisService.getEmailVerificationUserId.mockResolvedValue(999);
      usersRepository.findOne.mockResolvedValue(null);

      await expect(service.verifyEmail('valid-token', mockContext)).rejects.toThrow(BadRequestException);
    });
  });

  // ─── refresh ─────────────────────────────────────────────
  describe('refresh', () => {
    const mockRefreshPayload = {
      sub: 1,
      email: 'test@example.com',
      type: 'refresh',
      tokenId: 'test-token-uuid',
    };

    // DB 행 하나가 유일한 장부다 — 분기는 이 행의 상태(폐기 여부 · 회전 여부 · 회전 시각)로만 갈린다.
    // (예전 테스트는 "Redis 에선 유효, DB 에선 폐기"라는 운영에서 생길 수 없는 상태를 가정해, 죽은 분기를 통과시켰다.)
    const liveRow = { id: 'test-token-uuid', userId: 1, tokenHash: 'mock-hash', isRevoked: false, isPersistent: false };
    const secondsAgo = (s: number) => new Date(Date.now() - s * 1000);
    const rotatedRow = (s: number) => ({ ...liveRow, isRevoked: true, revokedAt: secondsAgo(s), lastUsedAt: secondsAgo(s) });
    const revokeAllCall = [{ userId: 1, isRevoked: false }, expect.objectContaining({ isRevoked: true })];
    const auditReasons = () => auditService.log.mock.calls.map(([e]) => e.metadata?.reason).filter(Boolean);

    beforeEach(() => {
      setupTokenMocks();
      (jwtService.verify as jest.Mock).mockReturnValue(mockRefreshPayload);
      jest.spyOn(service as any, 'hashToken').mockReturnValue('mock-hash');
      usersRepository.findOne.mockResolvedValue(mockUser);
      refreshTokenRepository.update.mockResolvedValue({ affected: 1 });
    });

    it('성공: 원자적 회전(아직 안 쓴 행만 표시) 후 새 토큰 쌍', async () => {
      refreshTokenRepository.findOne.mockResolvedValue(liveRow);

      const result = await service.refresh('some-refresh-token', mockContext);

      expect(result.accessToken).toBeDefined();
      expect(result.refreshToken).toBeDefined();
      // 조건에 isRevoked:false 가 들어가야 동시 요청 중 하나만 이긴다 · lastUsedAt 이 "회전" 표시
      expect(refreshTokenRepository.update).toHaveBeenCalledWith(
        { id: 'test-token-uuid', userId: 1, isRevoked: false },
        expect.objectContaining({ isRevoked: true, revokedAt: expect.any(Date), lastUsedAt: expect.any(Date) }),
      );
      expect(redisService.setSessionsRevokedAt).not.toHaveBeenCalled();
    });

    it('실패: verify 실패 → UnauthorizedException', async () => {
      (jwtService.verify as jest.Mock).mockImplementation(() => {
        throw new Error('jwt expired');
      });

      await expect(service.refresh('expired-token', mockContext)).rejects.toThrow(UnauthorizedException);
    });

    it('실패: DB 에 행 없음 / 해시 불일치 → 401 만(세션 폐기 없음)', async () => {
      refreshTokenRepository.findOne.mockResolvedValue(null);
      await expect(service.refresh('unknown-token', mockContext)).rejects.toThrow(UnauthorizedException);

      refreshTokenRepository.findOne.mockResolvedValue({ ...liveRow, tokenHash: 'other-hash' });
      await expect(service.refresh('forged-token', mockContext)).rejects.toThrow(UnauthorizedException);

      expect(refreshTokenRepository.update).not.toHaveBeenCalled();
    });

    it('재사용 감지: 회전된 지 유예(10초)를 넘긴 토큰 → 전 세션 폐기(refresh + access 기준 시각) + 감사 로그', async () => {
      refreshTokenRepository.findOne.mockResolvedValue(rotatedRow(60));

      await expect(service.refresh('reused-token', mockContext)).rejects.toThrow('보안 위반');

      expect(refreshTokenRepository.update).toHaveBeenCalledWith(...revokeAllCall);
      expect(redisService.setSessionsRevokedAt).toHaveBeenCalledWith(1, expect.any(Number), 900);
      expect(auditReasons()).toEqual(['token_reuse_detected']);
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('유예 안: 회전 2초 뒤 옛 토큰 → 401 만, 폐기도 새 토큰도 없다(기록은 남긴다)', async () => {
      refreshTokenRepository.findOne.mockResolvedValue(rotatedRow(2));

      await expect(service.refresh('retried-token', mockContext)).rejects.toThrow('만료되거나 무효화된 토큰');

      expect(refreshTokenRepository.update).not.toHaveBeenCalled();
      expect(redisService.setSessionsRevokedAt).not.toHaveBeenCalled();
      expect(auditReasons()).toEqual(['token_reuse_within_grace']);
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('회전이 아닌 폐기(로그아웃·비번 변경 — lastUsedAt 없음)는 오래전이어도 재사용으로 세지 않는다', async () => {
      refreshTokenRepository.findOne.mockResolvedValue({ ...liveRow, isRevoked: true, revokedAt: secondsAgo(3600), lastUsedAt: null });

      await expect(service.refresh('logged-out-token', mockContext)).rejects.toThrow('만료되거나 무효화된 토큰');

      expect(refreshTokenRepository.update).not.toHaveBeenCalled();
      expect(redisService.setSessionsRevokedAt).not.toHaveBeenCalled();
      expect(auditReasons()).toEqual([]);
    });

    it('동시 요청의 패자: 조회 땐 살아 있었지만 표시(update)에서 진다 → 401, 새 토큰 없음, 전 세션 폐기도 없음', async () => {
      refreshTokenRepository.findOne.mockResolvedValue(liveRow);
      refreshTokenRepository.update.mockResolvedValue({ affected: 0 });

      await expect(service.refresh('raced-token', mockContext)).rejects.toThrow(UnauthorizedException);

      expect(refreshTokenRepository.update).toHaveBeenCalledTimes(1); // 회전 시도 1번뿐 — 전 세션 폐기 update 없음
      expect(redisService.setSessionsRevokedAt).not.toHaveBeenCalled();
      expect(auditReasons()).toEqual(['token_reuse_within_grace']);
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  // ─── logout ──────────────────────────────────────────────
  describe('logout', () => {
    it('성공: 블랙리스트 등록 + refresh 토큰 무효화', async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 900;
      (jwtService.decode as jest.Mock).mockReturnValue({ exp: futureExp });
      redisService.addToBlacklist.mockResolvedValue(undefined);
      (jwtService.verify as jest.Mock).mockReturnValue({ tokenId: 'uuid', type: 'refresh' });
      refreshTokenRepository.update.mockResolvedValue({});

      const result = await service.logout(1, 'access-token', 'refresh-token', mockContext);

      expect(result.message).toContain('로그아웃');
      expect(redisService.addToBlacklist).toHaveBeenCalledWith('access-token', expect.any(Number));
    });
  });

  // ─── 세션 일괄 무효화 (비밀번호 변경 등) ────────────────────
  describe('revokeAllSessions / verifyAccessToken', () => {
    const now = () => Math.floor(Date.now() / 1000);

    it('revokeAllSessions: refresh 전부 폐기 + 기준 시각 기록 + 요청 토큰 블랙리스트', async () => {
      refreshTokenRepository.update.mockResolvedValue({});
      (jwtService.decode as jest.Mock).mockReturnValue({ exp: now() + 600 });

      await service.revokeAllSessions(1, 'access-token');

      expect(refreshTokenRepository.update).toHaveBeenCalledWith(
        { userId: 1, isRevoked: false },
        expect.objectContaining({ isRevoked: true }),
      );
      // TTL 은 access 토큰 수명(15분) — 그 뒤에는 이전 발급분이 전부 만료돼 있다
      expect(redisService.setSessionsRevokedAt).toHaveBeenCalledWith(1, expect.any(Number), 900);
      expect(redisService.addToBlacklist).toHaveBeenCalledWith('access-token', expect.any(Number));
      // MCP OAuth refresh 도 같이 폐기하라고 알린다(D11) — await 해서 응답 전에 끝난다
      expect(events.emitAsync).toHaveBeenCalledWith(SESSIONS_REVOKED_EVENT, { userId: 1 });
    });

    it('verifyAccessToken: 기준 시각 이전에 발급된 토큰은 거절(다른 기기의 토큰)', async () => {
      redisService.isBlacklisted.mockResolvedValue(false);
      (jwtService.verify as jest.Mock).mockReturnValue({ sub: 1, iat: now() - 60 });
      redisService.getSessionsRevokedAt.mockResolvedValue(now());

      await expect(service.verifyAccessToken('old-token')).rejects.toThrow(UnauthorizedException);
    });

    it('verifyAccessToken: 기준 시각과 같은 초·이후에 발급된 토큰은 통과(변경 직후 새로 로그인한 토큰)', async () => {
      const revokedAt = now();
      redisService.isBlacklisted.mockResolvedValue(false);
      redisService.getSessionsRevokedAt.mockResolvedValue(revokedAt);

      (jwtService.verify as jest.Mock).mockReturnValue({ sub: 1, iat: revokedAt });
      await expect(service.verifyAccessToken('same-second')).resolves.toMatchObject({ sub: 1 });

      (jwtService.verify as jest.Mock).mockReturnValue({ sub: 1, iat: revokedAt + 5 });
      await expect(service.verifyAccessToken('new-token')).resolves.toMatchObject({ sub: 1 });
    });

    it('verifyAccessToken: 기준 시각이 없으면(무효화한 적 없음) 통과', async () => {
      redisService.isBlacklisted.mockResolvedValue(false);
      (jwtService.verify as jest.Mock).mockReturnValue({ sub: 1, iat: now() - 60 });
      redisService.getSessionsRevokedAt.mockResolvedValue(null);

      await expect(service.verifyAccessToken('token')).resolves.toMatchObject({ sub: 1 });
    });
  });
});
