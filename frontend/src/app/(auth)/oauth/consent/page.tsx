import { Suspense } from 'react';
import type { Metadata } from 'next';
import ConsentContent from './ConsentContent';

export const metadata: Metadata = {
  title: 'MCP 클라이언트 연결 요청',
  robots: { index: false, follow: false },
};

/** MCP OAuth 동의 화면 — useSearchParams 를 쓰므로 Suspense 경계가 필요하다 */
export default function OAuthConsentPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center min-h-[400px]">
          <div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <ConsentContent />
    </Suspense>
  );
}
