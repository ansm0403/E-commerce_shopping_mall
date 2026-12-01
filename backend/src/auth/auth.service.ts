import { DEMO_ROLES, DemoRole, demoConfigKey, DemoPolicyService } from '../demo/demo-policy.service';
import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { RefreshTokenEntity } from './entity/refresh-token.entity';
import { AuditAction } from '../audit/entity/audit-log.entity';
import { RedisService } from '../intrastructure/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { UserModel } from '../user/entity/user.entity';
import { RoleEntity, Role } from '../user/entity/role.entity';
import { RegisterDto } from './dto/register.dto';
import { EmailService } from '../intrastructure/emailVerify/email.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SESSIONS_REVOKED_EVENT, SessionsRevokedEvent } from '../oauth/oauth.events';

interface JwtPayload {
  sub: number;
  email: string;
  roles?: Role[];
  type: 'access' | 'refresh';
  tokenId?: string;
  isDemo?: boolean;
  /** Stable across refresh rotation; separates each visitor's checkout data. */
  demoSessionId?: string;
  /**
   * 토큰 고유 ID(JWT 표준 클레임). access 토큰에만 넣는다.
   *
   * 없으면 같은 사용자에게 같은 초에 발급된 access 토큰은 payload 가 완전히 같아
   * **서명까지 동일한 문자열**이 된다. 로그아웃 블랙리스트는 토큰 문자열을 키로 쓰므로
   * (`blacklist:<token>`), 로그아웃 직후 1초 안에 발급된 새 토큰이 남의 블랙리스트에
   * 걸려 401 이 된다 — 2026-09-18 운영 검증 중 실제 재현(웹 로그아웃 → 모바일 refresh).
   * refresh 토큰은 tokenId(uuid)가 이미 있어 같은 문제가 없다.
   */
  jti?: string;
}

interface LoginContext {
  ipAddress: string;
  userAgent?: string;
  deviceId?: string;
}

@Injectable()
export class AuthService {
  private demoOptionsCache?: {expires: number; value: {enabled: boolean; roles: Record<DemoRole, boolean>}};
  private readonly ACCESS_TOKEN_EXPIRATION = 900; // 15분
  /** access 토큰 수명(초) — auth.module 의 JwtModule signOptions.expiresIn('15m')과 같아야 한다 */
  private static readonly ACCESS_TOKEN_TTL_SECONDS = 900;
  private readonly REFRESH_TOKEN_EXPIRATION = 604800; // 7일
  /**
   * 회전 직후 이 시간 안에 옛 refresh 가 다시 오면 재사용 감지(전 세션 폐기)를 하지 않고 401 만 준다.
   * 동시 요청의 패자는 밀리초, 응답 유실 뒤 즉시 재시도는 수 초 — 10초면 둘 다 들어온다.
   * 유예 안에서도 새 토큰은 주지 않으므로 길게 잡을 이유가 없다(Okta 기본 30초는 유예 안에서 토큰을 준다).
   */
  private static readonly REFRESH_REUSE_GRACE_MS = 10_000;
  private readonly MAX_LOGIN_ATTEMPTS = 5;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly auditLogService: AuditService,
    private readonly emailService: EmailService,
    @InjectRepository(UserModel)
    private readonly usersRepository: Repository<UserModel>,
    @InjectRepository(RefreshTokenEntity)
    private readonly refreshTokenRepository: Repository<RefreshTokenEntity>,
    @InjectRepository(RoleEntity)
    private readonly roleRepository: Repository<RoleEntity>,
    private readonly demoPolicy: DemoPolicyService,
    private readonly events: EventEmitter2,
  ) {}

  async getMe(id: number) {
    const user = await this.usersRepository.findOne({
      where: { id },
      relations: ['roles'],
    });

    if (!user) {
      throw new UnauthorizedException('사용자를 찾을 수 없습니다.');
    }

    const { password, ...result } = user;
    return result;
  }

  // ===== 회원가입 =====
  async register(
    dto: RegisterDto,
    context: LoginContext,
  ) {
    // Rate Limiting: IP당 1분에 3회 제한 (봇 가짜 계정 양산 방지)
    const canAttempt = await this.redisService.checkRateLimit(
      `register:${context.ipAddress}`,
      3,
      60,
    );

    if (!canAttempt) {
      throw new HttpException(
        '너무 많은 요청입니다. 잠시 후 다시 시도해주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 이메일 중복 확인
    const emailExists = await this.usersRepository.exists({
      where: { email: dto.email },
    });

    if (emailExists) {
      throw new BadRequestException('이미 사용 중인 이메일입니다.');
    }

    // 비밀번호 해싱
    const hashedPassword = await bcrypt.hash(dto.password, 12);

    // 사용자 생성
    const user = this.usersRepository.create({
      email: dto.email,
      nickName: dto.nickName,
      password: hashedPassword,
      phoneNumber: dto.phoneNumber,
      address: dto.address,
    });

    const buyerRole = await this.roleRepository.findOne({ where: { name: Role.BUYER } });
    user.roles = buyerRole ? [buyerRole] : [];

    const savedUser = await this.usersRepository.save(user);

    // 이메일 인증 토큰 생성
    const verificationToken = this.generateSecureToken();
    await this.redisService.storeEmailVerificationToken(
      savedUser.id,
      verificationToken,
      3600, // 1시간
    );

    // 감사 로그
    await this.auditLogService.log({
      userId: savedUser.id,
      action: AuditAction.REGISTER,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    // 이메일 인증 메일 전송
    // 발송 실패는 provider 가 예외 대신 { success:false } 로 돌려준다(Sentry 보고는 provider 가 함).
    // 유저는 이미 저장됐으므로 가입 자체는 성공으로 두되, 쿨다운을 걸지 않아
    // 사용자가 곧바로 재발송을 누를 수 있게 한다.
    const { success: emailSent } = await this.emailService.sendVerificationEmail(
      savedUser.email,
      verificationToken,
    );

    if (!emailSent) {
      return {
        message:
          '회원가입은 완료되었지만 인증 메일 발송에 실패했습니다. 잠시 후 인증 메일 재발송을 눌러주세요.',
        emailSent: false,
      };
    }

    // 재발송 쿨다운 설정 (3분)
    await this.redisService.setEmailVerificationCooldown(savedUser.id);

    return {
      message: '회원가입이 완료되었습니다. 이메일을 확인해주세요.',
      emailSent: true,
    };
  }

  // ===== 이메일 인증 =====
  async verifyEmail(token: string, context: LoginContext) {
    // Rate Limiting: IP당 1분에 10회 제한 (토큰 brute force 방지)
    const canAttempt = await this.redisService.checkRateLimit(
      `verify-email:${context.ipAddress}`,
      10,
      60,
    );

    if (!canAttempt) {
      throw new HttpException(
        '너무 많은 요청입니다. 잠시 후 다시 시도해주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const userId = await this.redisService.getEmailVerificationUserId(token);

    if (!userId) {
      throw new BadRequestException('유효하지 않거나 만료된 인증 토큰입니다.');
    }

    await this.auditLogService.log({
      userId,
      action: AuditAction.EMAIL_VERIFIED,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    const user = await this.usersRepository.findOne({
      where: { id: userId },
      relations: ['roles'],
    });

    if (!user) {
      throw new BadRequestException('사용자를 찾을 수 없습니다.');
    }

    // 이메일 인증 완료 처리
    user.isEmailVerified = true;
    await this.usersRepository.save(user);

    return this.generateTokens(user, context, false);
  }

  // ===== 로그인 =====
  async login(
    dto: { email: string; password: string, rememberMe?: boolean },
    context: LoginContext,
    demoRole?: DemoRole,
  ) {
    // Rate Limiting 체크
    const canAttempt = await this.redisService.checkRateLimit(
      `login:${context.ipAddress}`,
      10, // IP당 10회`
      300, // 5분
    );

    if (!canAttempt) {
      throw new HttpException(
        '너무 많은 로그인 시도입니다. 잠시 후 다시 시도해주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 로그인 시도 횟수 확인
    const attempts = await this.redisService.getLoginAttempts(dto.email);

    if (!demoRole && attempts >= this.MAX_LOGIN_ATTEMPTS) {
      const remainingTime = await this.redisService.getLoginAttemptsRemainingTime(dto.email);

      await this.auditLogService.log({
        action: AuditAction.ACCOUNT_LOCKED,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { email: dto.email },
        success: false,
      });

      throw new HttpException(
        `계정이 잠겼습니다. ${Math.ceil(remainingTime / 60)}분 후 다시 시도해주세요.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 사용자 조회
    const user = await this.usersRepository.findOne({
      where: { email: dto.email },
      relations: ['roles'],
    });

    if (!user) {
      if (demoRole) throw new ForbiddenException({message: '선택한 체험 계정이 준비되지 않았습니다.', code: 'DEMO_UNAVAILABLE'});
      await this.redisService.incrementLoginAttempts(dto.email);

      await this.auditLogService.log({
        action: AuditAction.FAILED_LOGIN,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { email: dto.email, reason: 'user_not_found' },
        success: false,
      });

      throw new UnauthorizedException('이메일 또는 비밀번호가 올바르지 않습니다.');
    }

    if (demoRole && !await this.isValidDemoUser(user, demoRole)) throw new ForbiddenException({message: '체험 계정이 준비되지 않았습니다.', code: 'DEMO_UNAVAILABLE'});

    // 비밀번호 검증
    const isPasswordValid = await bcrypt.compare(dto.password, user.password);

    if (!isPasswordValid) {
      if (demoRole) throw new ForbiddenException({message: '체험 계정 설정을 확인할 수 없습니다.', code: 'DEMO_UNAVAILABLE'});
      await this.redisService.incrementLoginAttempts(dto.email);

      await this.auditLogService.log({
        userId: user.id,
        action: AuditAction.FAILED_LOGIN,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { reason: 'invalid_password' },
        success: false,
      });

      throw new UnauthorizedException('이메일 또는 비밀번호가 올바르지 않습니다.');
    }

    // 이메일 인증 여부 확인
    if (!user.isEmailVerified) {
      throw new ForbiddenException(
        '이메일 인증이 완료되지 않았습니다. 이메일을 확인하거나 인증 메일을 재발송해주세요.',
      );
    }

    // 로그인 성공 - 시도 횟수 초기화
    await this.redisService.resetLoginAttempts(dto.email);

    await this.auditLogService.log({
      userId: user.id,
      action: AuditAction.LOGIN,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { deviceId: context.deviceId },
    });

    const rememberMe = !!dto.rememberMe;

    return this.generateTokens(user, context, rememberMe);
  }

  private async isValidDemoUser(user: UserModel, role: DemoRole) {
    const expected = role === 'seller' ? ['buyer', 'seller'] : [role];
    const roles = user.roles.map(r => r.name);
    return user.isDemo === true && user.isEmailVerified && roles.length === expected.length
      && expected.every(r => roles.includes(r as Role))
      && (role !== 'seller' || !!await this.demoPolicy.approvedSeller(user.id));
  }
  async demoOptions() {
    if (this.demoOptionsCache && this.demoOptionsCache.expires > Date.now()) return this.demoOptionsCache.value;
    const enabled = this.configService.get('DEMO_LOGIN_ENABLED') === 'true';
    const roles = {buyer: false, seller: false, admin: false};
    if (enabled) for (const role of DEMO_ROLES) {
      const email = this.configService.get<string>(demoConfigKey(role, 'EMAIL'));
      const password = this.configService.get<string>(demoConfigKey(role, 'PASSWORD'));
      const user = email && password ? await this.usersRepository.findOne({where: {email}, relations: ['roles']}) : null;
      roles[role] = !!user && await this.isValidDemoUser(user, role);
    }
    const value = {enabled, roles};
    this.demoOptionsCache = {expires: Date.now() + 5000, value};
    return value;
  }
  async demoStatus(userId: number) { return this.demoPolicy.status(userId); }
  async demoLogin(context: LoginContext, role: DemoRole = 'admin') {
    if (this.configService.get('DEMO_LOGIN_ENABLED') !== 'true') throw new ForbiddenException('데모 로그인이 비활성화되어 있습니다.');
    const email = this.configService.get<string>(demoConfigKey(role, 'EMAIL'));
    const password = this.configService.get<string>(demoConfigKey(role, 'PASSWORD'));
    if (!email || !password) throw new ForbiddenException({message: '선택한 체험 계정이 준비되지 않았습니다.', code: 'DEMO_UNAVAILABLE'});
    return this.login({email, password, rememberMe: false}, context, role);
  }

  // ===== 토큰 생성 =====
  private async generateTokens(user: UserModel, context: LoginContext, isPersistent: boolean, demoSessionId?: string) {
    const tokenId = crypto.randomUUID();
    const demoSession = user.isDemo ? (demoSessionId || crypto.randomUUID()) : undefined;

    // Access Token
    // jti: 발급마다 다른 값 → 같은 초에 발급돼도 토큰 문자열이 겹치지 않는다(JwtPayload.jti 주석 참고).
    const accessPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      type: 'access',
      roles: user.roles?.map((r) => r.name) ?? [],
      isDemo: user.isDemo ?? false,
      jti: crypto.randomUUID(),
      ...(demoSession ? { demoSessionId: demoSession } : {}),
    };

    const accessToken = this.jwtService.sign(accessPayload, {
      secret: this.configService.get('JWT_SECRET'),
      expiresIn: this.ACCESS_TOKEN_EXPIRATION,
    });

    // Refresh Token
    const refreshPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      type: 'refresh',
      tokenId,
      ...(demoSession ? { demoSessionId: demoSession } : {}),
    };

    const refreshToken = this.jwtService.sign(refreshPayload, {
      secret: this.configService.get('JWT_REFRESH_SECRET'),
      expiresIn: this.REFRESH_TOKEN_EXPIRATION,
    });

    // Refresh Token DB 저장
    const refreshTokenHash = this.hashToken(refreshToken);
    const expiresAt = new Date(Date.now() + this.REFRESH_TOKEN_EXPIRATION * 1000);

    await this.refreshTokenRepository.save({
      id: tokenId,
      userId: user.id,
      tokenHash: refreshTokenHash,
      expiresAt,
      userAgent: context.userAgent,
      ipAddress: context.ipAddress,
      deviceId: context.deviceId,
      isPersistent,
    });

    return {
      accessToken,
      refreshToken,
      expiresIn: this.ACCESS_TOKEN_EXPIRATION,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        email: user.email,
        nickName: user.nickName,
        roles: user.roles?.map((r) => r.name) ?? [],
        isDemo: user.isDemo ?? false,
      },
      isPersistent,
    };
  }

  // ===== 토큰 갱신 =====
  async refresh(refreshToken: string, context: LoginContext) {
    let payload: JwtPayload;

    try {
      payload = this.jwtService.verify(refreshToken, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
      });
    } catch (error) {
      throw new UnauthorizedException('유효하지 않은 Refresh Token입니다.');
    }

    if (payload.type !== 'refresh') {
      throw new UnauthorizedException('Refresh Token이 아닙니다.');
    }

    if (!payload.tokenId) {
      throw new UnauthorizedException('유효하지 않은 Refresh Token 형식입니다.');
    }

    // DB 가 유일한 장부다. (예전엔 Redis 를 먼저 봤는데, 회전 때 Redis 키도 같이 지워져
    // 회전된 토큰은 늘 거기서 일반 401 로 끝났다 → 아래 재사용 감지가 실행될 수 없었다.)
    const storedToken = await this.refreshTokenRepository.findOne({
      where: { id: payload.tokenId, userId: payload.sub },
    });

    if (!storedToken || storedToken.tokenHash !== this.hashToken(refreshToken)) {
      throw new UnauthorizedException('만료되거나 무효화된 토큰입니다.');
    }

    if (storedToken.isRevoked) {
      return this.rejectRevokedRefresh(storedToken, context);
    }

    // 회전 = "아직 안 쓴 토큰이면 지금 쓴 것으로 표시"를 한 문장으로(원자적).
    // 찾기와 표시를 나누면 그 틈에 같은 토큰의 동시 요청이 모두 통과해 세션이 갈라진다(e2e 실측: 동시 5건 → 5건 발급).
    // lastUsedAt 은 회전 때만 찍는다 — 폐기된 토큰이 "회전으로" 폐기됐는지를 이 값으로 구분한다(rejectRevokedRefresh).
    const now = new Date();
    const claimed = await this.refreshTokenRepository.update(
      { id: storedToken.id, userId: payload.sub, isRevoked: false },
      { isRevoked: true, revokedAt: now, lastUsedAt: now },
    );

    if (claimed.affected !== 1) {
      // 동시 요청 중 진 쪽 — 방금 다른 요청이 회전했다. 유예 안의 재사용과 같게 다룬다.
      return this.rejectRevokedRefresh({ ...storedToken, isRevoked: true, revokedAt: now, lastUsedAt: now }, context);
    }

    // 사용자 조회
    const user = await this.usersRepository.findOne({
      where: { id: payload.sub },
      relations: ['roles'],
    });

    if (!user) {
      throw new UnauthorizedException('사용자를 찾을 수 없습니다.');
    }

    await this.auditLogService.log({
      userId: user.id,
      action: AuditAction.TOKEN_REFRESH,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    const isPersistent = storedToken.isPersistent;

    // 새 토큰 생성
    return this.generateTokens(user, context, isPersistent, payload.demoSessionId);
  }

  /**
   * 이미 폐기된 refresh 가 왔을 때. 언제나 401 이고, 무엇을 더 하느냐만 다르다.
   *
   *   · 회전이 아닌 이유(로그아웃·비밀번호 변경·세션 해제)로 폐기된 토큰 → 401 만.
   *     재사용으로 세면 비밀번호를 바꿀 때마다 다른 기기에서 "재사용 감지"가 쌓인다.
   *   · 회전된 지 REFRESH_REUSE_GRACE_MS 안 → 401 만(폐기 없음, 새 토큰도 없음) + 기록.
   *     같은 토큰의 동시 요청 중 진 쪽이나 응답 유실 직후 재시도 — 대개 사용자 자신이다.
   *     유예 안에서도 토큰을 주지 않으므로 공격자가 얻는 것은 없다.
   *   · 그 밖(회전된 토큰이 한참 뒤 다시 옴) → **재사용 감지**: 이 사용자의 세션 전부 폐기.
   *     서버는 진짜 사용자와 공격자 중 누가 먼저 썼는지 모른다 — 둘 다 끊어야 공격자 몫도 끊긴다.
   *     revokeAllSessions 라서 refresh 뿐 아니라 이미 발급된 access(공격자가 막 받은 것 포함)도 즉시 거절된다.
   */
  private async rejectRevokedRefresh(
    token: Pick<RefreshTokenEntity, 'userId' | 'isRevoked' | 'revokedAt' | 'lastUsedAt'>,
    context: LoginContext,
  ): Promise<never> {
    const rotated = !!token.lastUsedAt;
    if (!rotated) {
      throw new UnauthorizedException('만료되거나 무효화된 토큰입니다.');
    }

    const sinceRotationMs = Date.now() - new Date(token.revokedAt ?? token.lastUsedAt).getTime();
    const audit = {
      userId: token.userId,
      action: AuditAction.TOKEN_REFRESH,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      success: false,
    };

    if (sinceRotationMs < AuthService.REFRESH_REUSE_GRACE_MS) {
      await this.auditLogService.log({ ...audit, metadata: { reason: 'token_reuse_within_grace', sinceRotationMs } });
      throw new UnauthorizedException('만료되거나 무효화된 토큰입니다.');
    }

    await this.revokeAllSessions(token.userId);
    await this.auditLogService.log({
      ...audit,
      metadata: { reason: 'token_reuse_detected', sinceRotationMs },
      errorMessage: '토큰 재사용 감지 - 모든 세션 무효화',
    });
    throw new UnauthorizedException('보안 위반이 감지되었습니다. 다시 로그인해주세요.');
  }

  // ===== 로그아웃 =====
  async logout(
    userId: number,
    accessToken: string,
    refreshToken: string,
    context: LoginContext,
  ) {
    // Access Token 블랙리스트 추가
    const accessPayload = this.jwtService.decode(accessToken) as any;
    if (accessPayload && accessPayload.exp) {
      const expiresIn = accessPayload.exp - Math.floor(Date.now() / 1000);
      if (expiresIn > 0) {
        await this.redisService.addToBlacklist(accessToken, expiresIn);
      }
    }

    // Refresh Token 무효화
    if (refreshToken) {
      try {
        const refreshPayload = this.jwtService.verify(refreshToken, {
          secret: this.configService.get('JWT_REFRESH_SECRET'),
        }) as JwtPayload;

        if (refreshPayload.tokenId) {
          await this.revokeRefreshToken(refreshPayload.tokenId, userId);
        }
      } catch (error) {
        // 이미 만료된 토큰은 무시
      }
    }

    await this.auditLogService.log({
      userId,
      action: AuditAction.LOGOUT,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    });

    return { message: '로그아웃 되었습니다.' };
  }

  // ===== 모든 세션 로그아웃 =====
  async logoutAllDevices(userId: number, context: LoginContext) {
    await this.revokeAllUserTokens(userId);

    await this.auditLogService.log({
      userId,
      action: AuditAction.LOGOUT,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { allDevices: true },
    });

    return { message: '모든 디바이스에서 로그아웃되었습니다.' };
  }

  /**
   * 비밀번호 변경 등 "자격 증명이 바뀐" 뒤에 부른다 — 이 사용자의 세션을 전부 끊는다.
   *   · refresh 토큰: 전부 폐기(DB + Redis) → 더 이상 갱신되지 않는다
   *   · access 토큰: 기준 시각을 남겨 **그 이전에 발급된 것은 verifyAccessToken 이 거절**한다(다른 기기 포함, 즉시)
   *   · 요청에 쓰인 access 토큰: 블랙리스트에도 올린다 — 기준 시각은 초 단위라 같은 초에 발급된 토큰은 못 거른다
   * 기준 시각의 TTL 은 access 토큰 수명(15분, auth.module signOptions)이면 충분하다.
   */
  async revokeAllSessions(userId: number, currentAccessToken?: string) {
    await this.revokeAllUserTokens(userId);
    await this.redisService.setSessionsRevokedAt(
      userId,
      Math.floor(Date.now() / 1000),
      AuthService.ACCESS_TOKEN_TTL_SECONDS,
    );
    // MCP OAuth refresh 도 같이(D11). access 는 위 기준 시각을 MCP 검증도 본다. await — 응답 전에 끊겨 있어야 한다.
    await this.events.emitAsync(SESSIONS_REVOKED_EVENT, { userId } satisfies SessionsRevokedEvent);

    if (currentAccessToken) {
      const payload = this.jwtService.decode(currentAccessToken) as { exp?: number } | null;
      const expiresIn = (payload?.exp ?? 0) - Math.floor(Date.now() / 1000);
      if (expiresIn > 0) {
        await this.redisService.addToBlacklist(currentAccessToken, expiresIn);
      }
    }
  }

  // ===== 토큰 검증 =====
  async verifyAccessToken(token: string): Promise<JwtPayload> {
    // 블랙리스트 확인
    const isBlacklisted = await this.redisService.isBlacklisted(token);
    if (isBlacklisted) {
      throw new UnauthorizedException('로그아웃된 토큰입니다.');
    }

    let payload: JwtPayload & { iat?: number };
    try {
      payload = this.jwtService.verify(token, {
        secret: this.configService.get('JWT_SECRET'),
      });
    } catch (error) {
      throw new UnauthorizedException('유효하지 않거나 만료된 토큰입니다.');
    }

    // 세션 일괄 무효화(비밀번호 변경 등) 이전에 발급된 토큰은 거절한다.
    // `<` 인 이유: iat 는 초 단위라, 무효화와 같은 초에 **새로 로그인해 받은** 토큰까지 막으면 안 된다.
    const revokedAt = await this.redisService.getSessionsRevokedAt(payload.sub);
    if (revokedAt !== null && typeof payload.iat === 'number' && payload.iat < revokedAt) {
      throw new UnauthorizedException('다시 로그인해주세요.');
    }

    return payload;
  }

  // ===== Private 헬퍼 메서드 =====
  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private generateSecureToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /** 회전이 아닌 폐기(로그아웃·세션 해제) — lastUsedAt 을 건드리지 않는다(rejectRevokedRefresh 가 회전과 구분하는 근거). */
  private async revokeRefreshToken(tokenId: string, userId: number) {
    await this.refreshTokenRepository.update(
      { id: tokenId, userId },
      { isRevoked: true, revokedAt: new Date() },
    );
  }

  private async revokeAllUserTokens(userId: number) {
    await this.refreshTokenRepository.update(
      { userId, isRevoked: false },
      { isRevoked: true, revokedAt: new Date() },
    );
  }

  // ===== 활성 세션 조회 =====
  async getActiveSessions(userId: number) {
    return this.refreshTokenRepository.find({
      where: { userId, isRevoked: false },
      select: ['id', 'userAgent', 'ipAddress', 'createdAt', 'lastUsedAt'],
      order: { createdAt: 'DESC' },
    });
  }

  // ===== 특정 세션 무효화 =====
  async revokeSession(userId: number, tokenId: string, context: LoginContext) {
    const token = await this.refreshTokenRepository.findOne({
      where: { id: tokenId, userId },
    });

    if (!token) {
      throw new BadRequestException('세션을 찾을 수 없습니다.');
    }

    await this.revokeRefreshToken(tokenId, userId);

    await this.auditLogService.log({
      userId,
      action: AuditAction.LOGOUT,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { revokedTokenId: tokenId },
    });

    return { message: '세션이 무효화되었습니다.' };
  }

  // ===== 인증 메일 재발송 =====
  async resendVerificationEmail(email: string, ipAddress: string) {
    // Rate Limiting: 1분에 3회 제한
    const canAttempt = await this.redisService.checkRateLimit(
      `resend-verify:${ipAddress}`,
      3,
      60,
    );

    if (!canAttempt) {
      throw new HttpException(
        '너무 많은 요청입니다. 잠시 후 다시 시도해주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.usersRepository.findOne({
      where: { email },
    });

    if (!user) {
      // 보안상 사용자 존재 여부를 노출하지 않음
      return { message: '해당 이메일로 인증 메일이 발송되었습니다.' };
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('이미 인증된 이메일입니다.');
    }

    // 쿨다운 확인 (이전 발송 후 3분 이내면 차단)
    const remainingCooldown = await this.redisService.getEmailVerificationCooldown(user.id);
    if (remainingCooldown > 0) {
      throw new BadRequestException(
        `인증 메일이 이미 발송되었습니다. ${Math.ceil(remainingCooldown / 60)}분 후 재발송할 수 있습니다.`,
      );
    }

    const verificationToken = this.generateSecureToken();
    await this.redisService.storeEmailVerificationToken(
      user.id,
      verificationToken,
      3600, // 1시간
    );

    const { success } = await this.emailService.sendVerificationEmail(
      user.email,
      verificationToken,
    );

    // 실패를 "발송되었습니다"로 덮으면 사용자는 오지 않을 메일을 기다리게 된다.
    // 쿨다운도 걸지 않아 복구 후 바로 재시도할 수 있게 한다.
    if (!success) {
      throw new ServiceUnavailableException(
        '인증 메일 발송에 실패했습니다. 잠시 후 다시 시도해주세요.',
      );
    }

    // 재발송 쿨다운 설정 (3분)
    await this.redisService.setEmailVerificationCooldown(user.id);

    return { message: '해당 이메일로 인증 메일이 발송되었습니다.' };
  }

  // checkEmailDuplicate · checkNicknameDuplicate 는 2026-10-20 에 라우트와 함께 삭제(ex-security-api-boundary.md §9).
}
