import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * 동적 등록(DCR, RFC 7591)으로 만들어진 OAuth 클라이언트 — MCP 클라이언트(Claude Code·Inspector 등).
 *
 * - CIMD 클라이언트(client_id 가 https URL)는 여기 저장하지 않는다 — 문서가 원본이고 허용 목록으로만 받는다(D6).
 * - 등록은 공개 엔드포인트라 누구나 행을 만들 수 있다. redirect_uri 는 루프백만 받으므로(D6) 행이 늘어도 토큰이 새지는 않는다.
 * - 지우면 그 클라이언트는 스스로 재등록하지 않고 사용자에게 재인증을 요구한다(1단계 실측) — 정리는 살아 있는 refresh 가 없는 것만.
 * - 이름(client_name)은 **자칭**이다. 동의 화면은 이것을 신원으로 보여 주지 않는다(3단계).
 */
@Entity('oauth_clients')
export class OAuthClientEntity {
  /** SDK 가 만든 uuid */
  @PrimaryColumn({ type: 'varchar', length: 64, primaryKeyConstraintName: 'PK_oauth_clients' })
  clientId: string;

  /** 등록 응답에 돌려준 메타데이터 전체(redirect_uris · grant_types · token_endpoint_auth_method · client_name …) */
  @Column({ type: 'jsonb' })
  metadata: Record<string, unknown>;

  /** confidential client 일 때만(우리 MCP 클라이언트는 public 이라 보통 null). 평문 비교라 해시하지 않는다 — SDK clientAuth 가 평문을 비교한다 */
  @Column({ type: 'varchar', length: 128, nullable: true })
  clientSecret: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
