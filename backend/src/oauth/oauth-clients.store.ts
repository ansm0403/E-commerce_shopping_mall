import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { OAuthClientEntity } from './entity/oauth-client.entity';
import { McpOAuthConfig } from './oauth.config';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entity/audit-log.entity';
import { currentOAuthRequestContext } from './oauth-request-context';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** D6 — http 루프백만. code 가 동의한 사람의 PC 밖으로 나가지 않게 한다(동의 피싱 방지). 포트는 RFC 8252 로 SDK 가 완화한다 */
export function isLoopbackRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname) && !u.hash;
  } catch {
    return false;
  }
}

export const isUrlClientId = (clientId: string) => clientId.startsWith('https://');

const CIMD_CACHE_MS = 10 * 60_000;
const CIMD_MAX_BYTES = 16 * 1024;
const CIMD_TIMEOUT_MS = 5_000;

/**
 * 클라이언트 저장소(D6) — SDK 의 `/register`·`/authorize`·`/token` 이 여기에 묻는다.
 *
 * - DCR: `oauth_clients` 표. redirect_uri 는 루프백만.
 * - CIMD: client_id 가 https URL 이면 **허용 목록에 있을 때만** 그 문서를 가져온다(임의 URL 을 가져오는 SSRF 가 없다).
 *   문서의 client_id 가 URL 과 같고, redirect 가 전부 루프백이고, public client(none)일 때만 받는다. 10분 캐시.
 */
@Injectable()
export class OAuthClientsStore implements OAuthRegisteredClientsStore {
  private readonly logger = new Logger(OAuthClientsStore.name);
  private readonly cimdCache = new Map<string, { expires: number; client: OAuthClientInformationFull }>();

  constructor(
    @InjectRepository(OAuthClientEntity) private readonly clients: Repository<OAuthClientEntity>,
    private readonly config: McpOAuthConfig,
    private readonly audit: AuditService,
  ) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (isUrlClientId(clientId)) return this.getCimdClient(clientId);
    const row = await this.clients.findOne({ where: { clientId } });
    if (!row) return undefined;
    return { ...(row.metadata as Omit<OAuthClientInformationFull, 'client_id'>), client_id: row.clientId, ...(row.clientSecret ? { client_secret: row.clientSecret } : {}) };
  }

  async registerClient(client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): Promise<OAuthClientInformationFull> {
    const full = client as OAuthClientInformationFull; // SDK 가 client_id 를 붙여서 넘긴다(clientIdGeneration 기본값)
    const bad = (full.redirect_uris ?? []).filter((u) => !isLoopbackRedirect(u));
    if (!full.redirect_uris?.length || bad.length) {
      throw new InvalidClientMetadataError(`redirect_uris must be http loopback (localhost, 127.0.0.1, [::1]); rejected: ${bad.join(', ') || '(none given)'}`);
    }
    const { client_secret, ...metadata } = full;
    await this.clients.insert({ clientId: full.client_id, metadata, clientSecret: client_secret ?? null });
    await this.audit.log({
      ...currentOAuthRequestContext(),
      action: AuditAction.OAUTH_CLIENT_REGISTERED,
      metadata: { clientId: full.client_id, clientName: full.client_name ?? null, redirectUris: full.redirect_uris },
    });
    return full;
  }

  private async getCimdClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (!this.config.cimdClients.includes(clientId)) return undefined;
    const cached = this.cimdCache.get(clientId);
    if (cached && cached.expires > Date.now()) return cached.client;

    try {
      const res = await fetch(clientId, { signal: AbortSignal.timeout(CIMD_TIMEOUT_MS), redirect: 'error' });
      const text = await res.text();
      if (!res.ok || text.length > CIMD_MAX_BYTES) throw new Error(`HTTP ${res.status}, ${text.length} bytes`);
      const doc = JSON.parse(text) as OAuthClientInformationFull;
      const reason =
        doc.client_id !== clientId ? 'client_id 가 문서 URL 과 다르다'
        : !doc.redirect_uris?.length || !doc.redirect_uris.every(isLoopbackRedirect) ? 'redirect_uris 가 루프백이 아니다'
        : doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none' ? 'public client 가 아니다'
        : null;
      if (reason) {
        this.logger.warn(`CIMD 문서 거절(${clientId}): ${reason}`);
        return undefined;
      }
      this.cimdCache.set(clientId, { expires: Date.now() + CIMD_CACHE_MS, client: doc });
      return doc;
    } catch (error) {
      this.logger.warn(`CIMD 문서를 가져오지 못했다(${clientId}): ${(error as Error).message}`);
      return cached?.client; // 만료된 캐시라도 있으면 쓴다 — claude.ai 가 잠깐 안 될 때 로그인 전체가 막히지 않게
    }
  }
}
