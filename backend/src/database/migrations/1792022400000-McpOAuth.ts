import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MCP OAuth 2.1(docs/roadmap/ex-mcp-oauth.md D7·D8) — DCR 클라이언트와 refresh token 가족.
 * 손으로 썼다: 개발 DB 에 SearchFoundation 이 없어 migration:generate 가 검색 테이블 차이까지 섞는다.
 * 컬럼 이름은 엔티티 속성 이름 그대로(TypeORM 기본 네이밍, camelCase 는 큰따옴표).
 */
export class McpOAuth1792022400000 implements MigrationInterface {
  name = 'McpOAuth1792022400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "oauth_clients" (
        "clientId" character varying(64) NOT NULL,
        "metadata" jsonb NOT NULL,
        "clientSecret" character varying(128),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_oauth_clients" PRIMARY KEY ("clientId")
      )`);
    await queryRunner.query(`
      CREATE TABLE "oauth_refresh_tokens" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "tokenHash" character varying(64) NOT NULL,
        "familyId" uuid NOT NULL,
        "clientId" character varying(512) NOT NULL,
        "userId" integer NOT NULL,
        "scope" character varying(255) NOT NULL DEFAULT '',
        "resource" character varying(512) NOT NULL,
        "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "familyExpiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "usedAt" TIMESTAMP WITH TIME ZONE,
        "revokedAt" TIMESTAMP WITH TIME ZONE,
        "revokedReason" character varying(32),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_oauth_refresh_tokens" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "IDX_oauth_refresh_tokens_tokenHash" ON "oauth_refresh_tokens" ("tokenHash")`);
    await queryRunner.query(`CREATE INDEX "IDX_oauth_refresh_tokens_familyId" ON "oauth_refresh_tokens" ("familyId")`);
    await queryRunner.query(`CREATE INDEX "IDX_oauth_refresh_tokens_userId" ON "oauth_refresh_tokens" ("userId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "oauth_refresh_tokens"`);
    await queryRunner.query(`DROP TABLE "oauth_clients"`);
  }
}
