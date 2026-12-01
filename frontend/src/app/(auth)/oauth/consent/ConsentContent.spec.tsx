import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AxiosError, AxiosHeaders } from 'axios';
import type { OAuthConsentRequest } from '@shopping-mall/shared';
import ConsentContent from './ConsentContent';
import { decideConsent, getConsentRequest } from '../../../../service/oauth';
import { navigateToClient } from '../../../../lib/oauth/loopback-redirect';

/**
 * MCP OAuth 동의 화면 — 상태별로 무엇을 보여 주고, 무엇을 누를 수 있나(docs/roadmap/ex-mcp-oauth.md 3단계).
 * 핵심: 확인된 출처와 자칭 이름을 구분 · 허용 불가 계정은 거절만 · 이동은 루프백일 때만.
 */
let requestParam: string | null = 'a'.repeat(43);
let authState = { user: { id: 1, email: 'admin@test.local' }, isLoggedIn: true, isChecking: false };

jest.mock('next/navigation', () => ({ useSearchParams: () => ({ get: () => requestParam }) }));
jest.mock('../../../../hooks/useRequireAuth', () => ({ useRequireAuth: () => authState }));
jest.mock('../../../../service/oauth', () => ({ getConsentRequest: jest.fn(), decideConsent: jest.fn() }));
jest.mock('../../../../lib/oauth/loopback-redirect', () => ({
  ...jest.requireActual('../../../../lib/oauth/loopback-redirect'),
  navigateToClient: jest.fn(),
}));

const base: OAuthConsentRequest = {
  client: { claimedName: 'Claude Code', verifiedHost: 'claude.ai' },
  redirectHost: 'localhost:43912',
  scopes: [{ name: 'mcp:read', description: '관리자 조회 도구 6개를 읽기 전용으로 사용합니다.' }],
  expiresAt: '2026-12-01T00:10:00.000Z',
  canApprove: true,
  blockedReason: null,
};
const axiosError = (status: number) =>
  new AxiosError('x', String(status), undefined, undefined, { status, statusText: '', headers: {}, config: { headers: new AxiosHeaders() }, data: {} });

function renderWith(request: Partial<OAuthConsentRequest> | Error) {
  if (request instanceof Error) jest.mocked(getConsentRequest).mockRejectedValue(request);
  else jest.mocked(getConsentRequest).mockResolvedValue({ data: { ...base, ...request } } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ConsentContent />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  requestParam = 'a'.repeat(43);
  authState = { user: { id: 1, email: 'admin@test.local' }, isLoggedIn: true, isChecking: false };
});

describe('ConsentContent', () => {
  it('CIMD 로 확인된 앱: 출처 확인 표시 · 권한 설명 · 코드가 갈 곳(이 PC) · 사용할 계정 · 허용/거절', async () => {
    renderWith({});
    expect(await screen.findByRole('heading', { name: 'MCP 클라이언트 연결 요청' })).toBeTruthy();
    expect(screen.getByText('claude.ai')).toBeTruthy();
    expect(screen.getByText(/에서 확인된 앱입니다/)).toBeTruthy();
    expect(screen.getByText(/읽기 전용으로 사용합니다/)).toBeTruthy();
    expect(screen.getByText('localhost:43912')).toBeTruthy();
    expect(screen.getByText('admin@test.local')).toBeTruthy();
    expect((screen.getByRole('button', { name: '허용' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: '거절' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('DCR(확인 안 됨): 이름을 신원으로 쓰지 않고 "스스로 밝힌 이름" + 경고', async () => {
    renderWith({ client: { claimedName: 'Claude Code', verifiedHost: null } });
    expect(await screen.findByText('확인되지 않은 앱')).toBeTruthy();
    expect(screen.getByText(/스스로 밝힌 이름: “Claude Code”/)).toBeTruthy();
    expect(screen.getByText(/직접 시작한 연결이 아니면 거절하세요/)).toBeTruthy();
    expect(screen.queryByText(/에서 확인된 앱입니다/)).toBeNull();
  });

  it('허용 → 루프백 주소로 이동하고 "허용했습니다"', async () => {
    jest.mocked(decideConsent).mockResolvedValue({ data: { redirectUrl: 'http://localhost:43912/callback?code=x&state=s' } } as never);
    renderWith({});
    fireEvent.click(await screen.findByRole('button', { name: '허용' }));
    await waitFor(() => expect(navigateToClient).toHaveBeenCalledWith('http://localhost:43912/callback?code=x&state=s'));
    expect(decideConsent).toHaveBeenCalledWith('a'.repeat(43), true);
    expect(await screen.findByRole('heading', { name: '연결을 허용했습니다' })).toBeTruthy();
  });

  it('서버가 바깥 주소를 주면 이동하지 않는다(코드를 남의 서버로 넘기지 않음)', async () => {
    jest.mocked(decideConsent).mockResolvedValue({ data: { redirectUrl: 'https://evil.example/cb?code=x' } } as never);
    renderWith({});
    fireEvent.click(await screen.findByRole('button', { name: '허용' }));
    expect((await screen.findByRole('alert')).textContent).toContain('안전하지 않은 이동 주소');
    expect(navigateToClient).not.toHaveBeenCalled();
  });

  it('거절 → access_denied 주소로 이동', async () => {
    jest.mocked(decideConsent).mockResolvedValue({ data: { redirectUrl: 'http://localhost:43912/callback?error=access_denied' } } as never);
    renderWith({});
    fireEvent.click(await screen.findByRole('button', { name: '거절' }));
    await waitFor(() => expect(navigateToClient).toHaveBeenCalledWith('http://localhost:43912/callback?error=access_denied'));
    expect(decideConsent).toHaveBeenCalledWith('a'.repeat(43), false);
  });

  it.each([
    ['not_admin', '관리자 계정만'],
    ['demo', '체험(데모) 계정으로는'],
  ] as const)('허용 불가(%s): 이유를 알리고 거절 버튼만', async (blockedReason, message) => {
    renderWith({ canApprove: false, blockedReason });
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(screen.queryByRole('button', { name: '허용' })).toBeNull();
    expect(screen.getByRole('button', { name: '거절' })).toBeTruthy();
  });

  it('만료·처리된 요청(404) → 다시 시작 안내', async () => {
    renderWith(axiosError(404));
    expect(await screen.findByRole('heading', { name: '만료되었거나 이미 처리된 요청' })).toBeTruthy();
  });

  it('결정 중 만료(404) → 알림, 이동 없음', async () => {
    jest.mocked(decideConsent).mockRejectedValue(axiosError(404));
    renderWith({});
    fireEvent.click(await screen.findByRole('button', { name: '허용' }));
    expect((await screen.findByRole('alert')).textContent).toContain('만료됐거나 이미 처리');
    expect(navigateToClient).not.toHaveBeenCalled();
  });

  it('주소에 request 가 없으면 잘못된 요청 · 로그인 확인 중이면 요청을 부르지 않는다', async () => {
    requestParam = null;
    const { unmount } = renderWith({});
    expect(screen.getByRole('heading', { name: '잘못된 연결 요청' })).toBeTruthy();
    unmount();

    requestParam = 'a'.repeat(43);
    authState = { user: null as never, isLoggedIn: false, isChecking: true };
    renderWith({});
    expect(screen.getByRole('status')).toBeTruthy();
    expect(getConsentRequest).not.toHaveBeenCalled();
  });
});
