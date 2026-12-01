/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

// ⚠️ Sentry 계측을 위해 반드시 다른 import보다 "최상단"에 위치해야 한다.
import './instrument';

import { ClassSerializerInterceptor, Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { AppModule } from './app/app.module';
import qs from 'qs';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import express from 'express';
import { join } from 'path';
import { mountMcpOAuth } from './oauth/oauth-router';

async function bootstrap() {
  // ⏱ 프로세스 타임존을 UTC 고정.
  // audit_logs.createdAt 등은 `timestamp without time zone`(naive=UTC wall-clock) 컬럼인데,
  // node-postgres 는 이 값을 읽을 때 "프로세스 로컬 타임존"으로 해석한다(KST 머신이면 -9h 어긋남).
  // 대시보드는 SQL 의 `AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Seoul'` 로 DB 안에서 변환해 무관하지만,
  // raw Date 를 그대로 직렬화하는 audit 조회 API 가 어긋났다. TZ=UTC 면 읽기/쓰기가 모두 UTC 로 일치.
  process.env.TZ = 'UTC';

  // rawBody: PortOne 웹훅 서명 검증(Standard Webhooks)은 파싱 전 **원문 바이트**가 필요하다.
  // body 파서가 req.rawBody 에 원문을 같이 남긴다(payment/portone-webhook-verifier.ts).
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // MCP OAuth 인가 서버 엔드포인트(/authorize·/token·메타데이터…) — MCP_OAUTH_ENABLED=true 일 때만.
  // 전역 CORS(아래 enableCors)보다 **먼저** 붙인다: 뒤면 브라우저 출처의 메타데이터·/register·/token 이 500(oauth-router.ts).
  mountMcpOAuth(app);

  // Cookie Parser 미들웨어 (쿠키 읽기 위해 필요)
  app.use(cookieParser());

  // 보안 헤더 설정 (CSP 포함)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://cdn.iamport.kr'],
          styleSrc: ["'self'", "'unsafe-inline'"], // emotion, styled-components 등을 위해
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'", 'http://localhost:4000', 'https://api.iamport.kr'],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          mediaSrc: ["'self'"],
          frameSrc: ['https://*.iamport.kr'],
        },
      },
      crossOriginEmbedderPolicy: false, // 개발 환경에서 CORS 문제 방지
    })
  );

  // CORS 설정
  // CORS_ORIGINS: 콤마로 구분된 허용 origin 목록 (이메일 링크용 FRONTEND_URL과 분리)
  // 로컬: http://localhost:3000 / 운영: https://shop.ansmoon.dev, https://shopping-mall-frontend-dusky.vercel.app(옛 주소 유지)
  // 운영은 Vercel 프록시 덕에 브라우저가 EC2를 직접 호출하지 않아 사실상 무의미하지만 명시해둠
  const allowedOrigins = (process.env.CORS_ORIGINS ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: (origin: string | undefined, cb: (error: Error | null, allow?: boolean) => void) => {
      // origin 없는 요청(서버사이드 fetch, curl 등)은 통과
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      cb(new Error(`Not allowed by CORS: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    // x-client: RN 앱이 토큰 응답 방식을 고르는 헤더(auth.controller buildTokenResponse).
    // 앱은 Origin 을 안 보내 CORS 와 무관하지만 일관성을 위해 등록(웹 영향 없음).
    allowedHeaders: ['Content-Type', 'Authorization', 'x-device-id', 'x-idempotency-key', 'x-client'],
  });

  const expressApp = app.getHttpAdapter().getInstance();

  // 리버스 프록시(nginx/Vercel) 뒤에서 X-Forwarded-For 로 실제 클라이언트 IP 를 복원한다.
  // TRUST_PROXY_HOPS 미설정(기본)이면 완전 비활성 = 기존 동작 그대로 — 프록시 없이 4000 이
  // 직접 노출된 현 운영 상태에서 XFF 헤더 위조로 IP 를 속일 수 없어야 하므로 env 로만 켠다.
  // (nginx 전환 4단계에서 EC2 env 에 TRUST_PROXY_HOPS 를 넣어 활성화 — docs/roadmap 참고)
  const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS);
  if (Number.isInteger(trustProxyHops) && trustProxyHops > 0) {
    expressApp.set('trust proxy', trustProxyHops);
  }

  // 상품 이미지 정적 서빙 — multer diskStorage 가 './uploads'(CWD 기준)에 저장하므로 같은 기준으로 맞춘다.
  // 글로벌 prefix(v1)를 타지 않아 http://localhost:4000/uploads/<filename> 으로 열린다.
  // ⚠ 로컬 디스크 저장이라 컨테이너 재배포 시 파일이 유실된다(S3 등 외부 스토리지 전환 전까지의 한계).
  expressApp.use('/uploads', express.static(join(process.cwd(), 'uploads')));

  expressApp.set('query parser', (str: string) => {
    return qs.parse(str, {
      allowDots: false,       // a.b.c 형식 비활성화
      allowPrototypes: false, // 보안: 프로토타입 오염 방지
      depth: 5,               // 최대 중첩 깊이
      parameterLimit: 100,    // 최대 파라미터 개수
      parseArrays: true,      // 배열 파싱 활성화
      comma: false,           // 쉼표로 배열 분리 (a=1,2,3)
      delimiter: '&',         // 파라미터 구분자
    });
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      // 필드 경계(docs/roadmap/ex-security-api-boundary.md §3): DTO 에 선언(class-validator 데코레이터)되지 않은
      // 본문·쿼리 필드를 버린다. 없을 때는 `status`·`userId`·`id` 같은 서버 전용 필드가 서비스까지 도달해
      // 셀러 신청에서 남의 승인 행을 덮어쓸 수 있었다(e2e 재현 backend-e2e/src/security/). 모든 @Body/@Query
      // 클래스의 속성에 데코레이터가 있는지는 scripts/security/check-dto-decorators.mjs 로 확인한다.
      // forbidNonWhitelisted: 모르는 필드를 조용히 버리지 않고 400 으로 거절한다(§4 4단계). 공격 시도도 클라이언트 버그도
      // 보이게 된다. 화면이 실제로 보내는 본문은 backend-e2e/src/security/normal-requests(D)와
      // scripts/security/compare-request-types.mjs 로 DTO 와 일치함을 확인한 뒤 켰다.
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  );

  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  const globalPrefix = 'v1';
  app.setGlobalPrefix(globalPrefix);
  const port = process.env.PORT || 4000;
  await app.listen(port);
  Logger.log(
    `🚀 Application is running on: http://localhost:${port}/${globalPrefix}`
  );
}

bootstrap();
