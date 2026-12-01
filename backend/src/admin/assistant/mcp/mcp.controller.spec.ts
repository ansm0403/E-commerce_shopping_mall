import type { Request, Response } from 'express';

/**
 * MCP 컨트롤러 — 배치(배열 본문) 거절. 분당 30회 제한은 HTTP 요청 단위라, 배치를 받으면 요청 1번에
 * 도구 호출을 수십 개 실을 수 있다(2026-12-01 로컬 실측: 40개 배치 × 30회 = 1,200회/분).
 * 가드·제한 자체는 e2e(role-boundary)와 수동 실측으로 본다 — 여기서는 핸들러 분기만.
 */

const handleRequest = jest.fn(async () => undefined);
const transportClose = jest.fn(async () => undefined);
const serverConnect = jest.fn(async () => undefined);
const serverClose = jest.fn(async () => undefined);
const createShopMcpServer = jest.fn(() => ({ connect: serverConnect, close: serverClose }));

jest.mock('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: class {
    handleRequest = handleRequest;
    close = transportClose;
  },
}));
jest.mock('./shop-mcp-server', () => ({ createShopMcpServer: (...args: unknown[]) => createShopMcpServer(...(args as [])) }));
// 엔티티 순환 import 가 @swc/jest 에서 TDZ 로 죽는 것을 피한다(shop-mcp-server.spec 과 같은 이유) — 데코레이터용 클래스만 있으면 된다.
jest.mock('../assistant.service', () => ({ AssistantService: class {} }));
jest.mock('../../../auth/guards/jwt-auth.guard', () => ({ JwtAuthGuard: class {} }));
jest.mock('../../../auth/guards/roles.guard', () => ({ RolesGuard: class {} }));
jest.mock('../../../user/entity/role.entity', () => ({ Role: { ADMIN: 'admin' } }));

import { McpController } from './mcp.controller';

function fakeRes() {
  const res = { statusCode: 200, body: undefined as unknown, on: jest.fn() } as unknown as Response & { body: unknown };
  res.status = jest.fn((code: number) => { res.statusCode = code; return res; }) as never;
  res.json = jest.fn((body: unknown) => { res.body = body; return res; }) as never;
  return res;
}

describe('McpController.handle', () => {
  const assistant = { availableTools: jest.fn(), executeTool: jest.fn() };
  const controller = new McpController(assistant as never);

  beforeEach(() => jest.clearAllMocks());

  it('배열 본문(JSON-RPC 배치)은 400 -32600 — 서버를 만들지도, 도구를 부르지도 않는다', async () => {
    const batch = Array.from({ length: 40 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'get_order_stats', arguments: {} } }));
    const res = fakeRes();

    await controller.handle({ body: batch } as Request, res, 1, ['admin' as never]);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ jsonrpc: '2.0', error: { code: -32600, message: 'Batch requests are not supported.' }, id: null });
    expect(createShopMcpServer).not.toHaveBeenCalled();
    expect(handleRequest).not.toHaveBeenCalled();
    expect(assistant.executeTool).not.toHaveBeenCalled();
  });

  it('빈 배열도 배치로 거절', async () => {
    const res = fakeRes();
    await controller.handle({ body: [] } as unknown as Request, res, 1, []);
    expect(res.statusCode).toBe(400);
    expect(handleRequest).not.toHaveBeenCalled();
  });

  it('단일 메시지는 그대로 전송 객체에 넘긴다', async () => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const req = { body } as Request;
    const res = fakeRes();

    await controller.handle(req, res, 1, ['admin' as never]);

    expect(createShopMcpServer).toHaveBeenCalledTimes(1);
    expect(serverConnect).toHaveBeenCalledTimes(1);
    expect(handleRequest).toHaveBeenCalledWith(req, res, body);
    expect(res.status).not.toHaveBeenCalled();
  });
});
