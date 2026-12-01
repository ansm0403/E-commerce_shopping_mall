import { Logger, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, HttpAdapterHost } from '@nestjs/core';
import { SentryModule } from '@sentry/nestjs/setup';
import { SentryGlobalFilter } from '@sentry/nestjs/setup';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { ProductModule } from '../product/product.module';
import { WishListModule } from '../wish-list/wish-list.module';
import { UserModule } from '../user/user.module';
import { ReviewModule } from '../review/review.module';
import { AuthModule } from '../auth/auth.module';
import { OAuthModule } from '../oauth/oauth.module';
import { ConfigModule } from '@nestjs/config';
import { RoleEntity } from '../user/entity/role.entity';
import { RolesSeedService } from '../common/seeds/roles.seed';
import { CategoryEntity } from '../category/entity/category.entity';
import { CategorySeedService } from '../common/seeds/category.seed';
import { SellerModule } from '../seller/seller.module';
import { CategoryModule } from '../category/category.module';
import { CartModule } from '../cart/cart.module';
import { OrderModule } from '../order/order.module';
import { PaymentModule } from '../payment/payment.module';
import { SettlementModule } from '../settlement/settlement.module';
import { InquiryModule } from '../inquiry/inquiry.module';
import { AuditModule } from '../audit/audit.module';
import { AdminModule } from '../admin/admin.module';
import { SeedModule } from '../seed/seed.module';
import { AiModule } from '../intrastructure/ai/ai.module';
import { AssistantModule } from '../admin/assistant/assistant.module';
import { OpsModule } from '../ops/ops.module';
import { DemoCheckoutApiModule } from '../demo/demo-checkout-api.module';
import { SearchIndexModule } from '../search/search-index.module';

/**
 * 양의 정수 env 를 읽는다. 자릿수만 허용 — parseInt 는 '1.5'·'1e3' 을 1 로 읽어 오타 하나가
 * 전역 제한을 1회로 만든다. 값이 있는데 형식이 틀리면 기본값으로 가되 경고를 남긴다(조용한 무시 방지).
 */
function envPositiveInt(key: string, fallback: number): number {
  const raw = process.env[key]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    Logger.warn(`${key}='${raw}' 은(는) 양의 정수가 아니라 기본값 ${fallback} 을 씁니다.`, 'AppModule');
    return fallback;
  }
  return parsed;
}

@Module({
  imports: [
    // Sentry: 다른 모듈보다 먼저 등록 (요청 컨텍스트/에러 캡처 활성화)
    SentryModule.forRoot(),
    ConfigModule.forRoot({
      envFilePath: '.env',
      isGlobal: true,
      validate(config) {
        if (!config['FRONTEND_URL']) {
          throw new Error(
            'FRONTEND_URL environment variable is required. ' +
              'Set it to the frontend URL (e.g. https://your-app.vercel.app)',
          );
        }
        return config;
      },
    }),
    ThrottlerModule.forRoot([
      {
        // 글로벌 기본: IP당 1분에 100회 — 봇은 이를 초과, 일반 사용자는 이 이내.
        // CI 의 HTTP e2e(backend-e2e)는 모든 요청이 한 IP(localhost)에서 병렬로 나가 이 제한에 걸리므로
        // THROTTLE_TTL_MS / THROTTLE_LIMIT env 로만 바꿀 수 있게 한다. 미설정이면 기존 값 그대로(운영 불변).
        // (ConfigModule.forRoot 가 위에서 먼저 평가돼 backend/.env 를 process.env 에 올린다 — TypeOrm 설정과 같은 전제)
        ttl: envPositiveInt('THROTTLE_TTL_MS', 60000),
        limit: envPositiveInt('THROTTLE_LIMIT', 100),
      },
    ]),
    EventEmitterModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: parseInt(process.env.POSTGRES_PORT || '4321', 10),
      username: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DB,
      autoLoadEntities: true,
      // 스키마는 마이그레이션으로만 변경한다 (2026-08-17 도입 — docs/roadmap/ex-db-migration.md).
      // 절차: 엔티티 수정 → nx run @shopping-mall/backend:migration:generate --name=<이름>
      //       → src/database/migrations/index.ts 에 등록 → migration:run
      // 실행은 앱 부팅이 아니라 배포 절차의 명시적 단계(§4-0-1 결정)이므로 migrationsRun 도 두지 않는다.
      synchronize: false,
    }),
    TypeOrmModule.forFeature([RoleEntity, CategoryEntity]),
    AuthModule,
    DemoCheckoutApiModule,
    SellerModule,
    CategoryModule,
    ProductModule,
    ReviewModule,
    UserModule,
    WishListModule,
    CartModule,
    OrderModule,
    PaymentModule,
    SettlementModule,
    InquiryModule,
    AuditModule,
    AdminModule,
    AiModule.forRoot(),
    ...(process.env['NODE_SEED'] === 'true' ? [] : [SearchIndexModule]),
    AssistantModule,
    // RN Ops Companion 백엔드(Sentry 인시던트 프록시). 키 없으면 비활성(503)이지만 모듈은 항상 뜬다.
    OpsModule,
    // MCP OAuth 2.1 인가 서버 저장소·토큰(ex-mcp-oauth.md 2단계) — 엔드포인트는 아직 없다(4단계 mount)
    OAuthModule,
    ...(process.env['NODE_SEED'] === 'true' ? [SeedModule] : []),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    RolesSeedService,
    CategorySeedService,
    // 처리되지 않은 예외를 Sentry로 캡처하는 전역 필터.
    // useClass 대신 useFactory로 HttpAdapterHost의 httpAdapter를 명시적으로 주입한다.
    // (SentryGlobalFilter가 상속한 BaseExceptionFilter는 응답 처리에 httpAdapter가
    //  필요한데, useClass로는 주입이 누락돼 'isHeadersSent' 크래시가 발생함)
    {
      provide: APP_FILTER,
      useFactory: (httpAdapterHost: HttpAdapterHost) =>
        new SentryGlobalFilter(httpAdapterHost.httpAdapter),
      inject: [HttpAdapterHost],
    },
    // 모든 HTTP 엔드포인트에 ThrottlerGuard를 전역 적용
    // 개별 엔드포인트에서 @Throttle()로 override, @SkipThrottle()로 제외 가능
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
