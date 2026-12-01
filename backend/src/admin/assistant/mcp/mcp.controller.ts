import { Controller, Delete, Get, Logger, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AssistantService } from '../assistant.service';
import { createShopMcpServer } from './shop-mcp-server';
import { McpEnabledGuard } from './mcp-enabled.guard';
import { McpAuthGuard } from '../../../oauth/mcp-auth.guard';
import { RolesGuard } from '../../../auth/guards/roles.guard';
import { DemoAccountGuard } from '../../../auth/guards/demo-account.guard';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { User } from '../../../auth/decorators/user.decorator';
import { Role } from '../../../user/entity/role.entity';
import { adminToolContext } from '../../../search/tool-execution-context';

/**
 * 관리자 어시스턴트 도구 6개를 내보내는 MCP 엔드포인트(ex-mcp-practice.md §4 — 플래그 기본 off, 운영은 .env 로 켠다).
 *
 * - 인증은 채팅과 같은 관리자 가드(D5) + **데모 관리자 차단**(`DemoAccountGuard`) + 분당 30회 제한.
 *   채팅은 Gemini 한도(분당 15회)가 호출을 늦추지만 MCP 는 도구를 직접 불러서, 공개된 데모 계정으로
 *   리뷰·문의 검색을 반복하면 임베딩 무료 한도(하루 1,000건)를 몇 분 만에 쓴다 — 그래서 채팅과 다르게 막는다.
 *   가드 순서: McpAuthGuard → RolesGuard → DemoAccountGuard → McpEnabledGuard(D6).
 * - 인증(ex-mcp-oauth.md D10): MCP_OAUTH_ENABLED 면 MCP OAuth access token 만, 아니면 웹 관리자 토큰(JwtAuthGuard) — McpAuthGuard.
 * - Streamable HTTP **stateless**(D4): 요청마다 서버·전송 객체를 새로 만들고 응답이 끝나면 닫는다.
 *   그래서 요청마다 그 요청의 인증 결과(관리자 id·역할)로 도구 실행 context 를 묶을 수 있다.
 * - JSON-RPC 배치(배열 본문)는 400 — 제한 우회 방지(handle 안 주석).
 * - 본문은 DTO 없이 `req.body` 를 그대로 넘긴다 — JSON-RPC 키(jsonrpc·method…)를 전역 ValidationPipe(forbidNonWhitelisted)가 400 으로 거절하지 않게.
 * - GET(서버→클라이언트 SSE)·DELETE(세션 종료)는 stateless 라 405. SDK 클라이언트는 405 를 "SSE 없음"으로 조용히 넘기지만
 *   404 는 오류로 올린다 — 그래서 라우트를 두고 405 를 준다.
 */
@Controller('admin/mcp')
@UseGuards(McpAuthGuard, RolesGuard, DemoAccountGuard)
@Roles(Role.ADMIN)
// 분당 30회(운영). 데코레이터 값은 전역 THROTTLE_LIMIT 보다 우선해서, CI 처럼 한 IP 로 스펙이 몰리면 MCP 호출만 429 가 났다
// (security-e2e: 역할 경계 12회 + mcp-oauth 약 20회 > 30) → MCP_THROTTLE_LIMIT 로만 높인다(요청 시점에 읽음, 기본 30).
@Throttle({ default: { ttl: 60000, limit: () => Number(process.env.MCP_THROTTLE_LIMIT) || 30 } })
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(private readonly assistant: AssistantService) {}

  @Post()
  @UseGuards(McpEnabledGuard)
  async handle(@Req() req: Request, @Res() res: Response, @User('sub') adminUserId: number, @User('roles') roles: Role[] = [], @User('oauthClientId') oauthClientId?: string): Promise<void> {
    // JSON-RPC 배치는 거절한다 — SDK 는 배열을 받아 전부 실행해서, 요청 1번에 도구 호출을 수십 개 담으면
    // 분당 30회 제한(HTTP 요청 단위)이 도구 호출 수의 상한이 아니게 된다(실측: 40개 배치 × 30회 = 1,200회/분).
    // MCP 2025-06-18 스펙에서 배치가 빠져 Claude Code 는 보내지 않는다.
    if (Array.isArray(req.body)) {
      res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Batch requests are not supported.' }, id: null });
      return;
    }
    const requestId = randomUUID();
    const server = createShopMcpServer({
      listTools: () => this.assistant.availableTools(),
      // 클라이언트가 호출을 취소하면 SDK 가 signal 을 끊는다 → executeTool 이 남은 조회를 멈춘다.
      // 채팅과 구분은 context 가 아니라 이 로그로 한다(D8 — 권한 판정 코드인 ToolExecutionContext 는 건드리지 않는다).
      callTool: (call, signal) => {
        this.logger.log(`[mcp] tools/call ${call.name} argKeys=${Object.keys(call.args ?? {}).join(',') || '-'} admin=${adminUserId} client=${oauthClientId ?? 'web-token'} req=${requestId}`);
        return this.assistant.executeTool(call, adminToolContext(adminUserId, roles, requestId, signal));
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  @Get()
  @UseGuards(McpEnabledGuard)
  rejectGet(@Res() res: Response): void {
    this.methodNotAllowed(res);
  }

  @Delete()
  @UseGuards(McpEnabledGuard)
  rejectDelete(@Res() res: Response): void {
    this.methodNotAllowed(res);
  }

  /** SDK 의 stateless 전송이 같은 상황에서 내는 응답과 같은 모양(JSON-RPC 오류 -32000). */
  private methodNotAllowed(res: Response): void {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  }
}
