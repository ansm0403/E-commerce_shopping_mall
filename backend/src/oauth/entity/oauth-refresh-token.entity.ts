import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 가족 폐기 사유 — 감사·디버깅용 */
export type OAuthRevokeReason = 'reuse' | 'code_reuse' | 'client_mismatch' | 'not_admin' | 'revoked' | 'sessions_revoked' | 'family_expired';

/**
 * MCP OAuth refresh token(D7) — 불투명 랜덤 문자열의 **해시만** 저장한다.
 *
 * 가족(family): 한 번의 동의(인가 코드 교환)로 시작된 회전 사슬. 회전하면 같은 familyId 로 새 행이 생기고 옛 행은 usedAt 이 찍힌다.
 * 이미 쓴(usedAt) 토큰이 유예(10초) 밖에서 다시 오면 **그 가족만** 폐기한다 — 웹 세션은 건드리지 않는다(웹은 사슬을 추적하지 않아 사용자 전체를 폐기).
 *
 * 수명 둘: expiresAt(개별 30일, 쓸 때마다 새로) · familyExpiresAt(가족 절대 90일, 회전해도 그대로 — 회전만 하면 영원히 사는 것을 막는다, RFC 9700).
 */
@Entity('oauth_refresh_tokens')
@Index('IDX_oauth_refresh_tokens_familyId', ['familyId'])
@Index('IDX_oauth_refresh_tokens_userId', ['userId'])
export class OAuthRefreshTokenEntity {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_oauth_refresh_tokens' })
  id: string;

  /** SHA-256(hex). 원문은 저장하지 않는다 — DB 가 새어도 토큰으로 못 쓴다 */
  @Index('IDX_oauth_refresh_tokens_tokenHash', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'uuid' })
  familyId: string;

  @Column({ type: 'varchar', length: 512 })
  clientId: string;

  @Column({ type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 255, default: '' })
  scope: string;

  /** audience — 이 가족이 쓸 수 있는 리소스(MCP 주소) */
  @Column({ type: 'varchar', length: 512 })
  resource: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz' })
  familyExpiresAt: Date;

  /** 회전에 쓰인 시각 — 있으면 "이미 쓴 토큰" */
  @Column({ type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  revokedReason: OAuthRevokeReason | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
