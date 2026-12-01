import { RoleDemoFixtures1791763200000 } from './1791763200000-RoleDemoFixtures';
import { MigrationInterface } from 'typeorm';
import { Init1786978325132 } from './1786978325132-Init';
import { OpsPushTables1789877464959 } from './1789877464959-OpsPushTables';
import { OpsAnalyses1789968335669 } from './1789968335669-OpsAnalyses';
import { OpsReviews1790001959888 } from './1790001959888-OpsReviews';
import { OpsToolCalls1790026688606 } from './1790026688606-OpsToolCalls';
import { OpsGuidedReview1790079789208 } from './1790079789208-OpsGuidedReview';
import { MockProductSeedKey1791676800000 } from './1791676800000-MockProductSeedKey';
import { DemoCheckout1791849600000 } from './1791849600000-DemoCheckout';
import { SearchFoundation1791936000000 } from './1791936000000-SearchFoundation';
import { McpOAuth1792022400000 } from './1792022400000-McpOAuth';

/**
 * 마이그레이션 명시적 등록 배열.
 *
 * ⚠ 글롭(`migrations: ['dist/migrations/*.js']`)을 쓰면 안 된다:
 * 이 백엔드는 nx 가 단일 dist/main.js 로 번들하므로 글롭이 읽을 파일이 없어
 * "0건 실행 후 정상 종료"로 조용히 실패한다. (docs/roadmap/ex-db-migration.md §4-1①)
 *
 * 절차: `nx run @shopping-mall/backend:migration:generate --name=<이름>` 으로
 * 파일을 생성한 뒤, 여기 import + 배열에 추가해야 실행 대상이 된다.
 * (등록을 잊으면 migration:run 이 "No migrations are pending" 을 출력하므로 즉시 눈에 띈다)
 */
export const migrations: Array<new () => MigrationInterface> = [
  Init1786978325132,
  OpsPushTables1789877464959,
  OpsAnalyses1789968335669,
  OpsReviews1790001959888,
  OpsToolCalls1790026688606,
  OpsGuidedReview1790079789208,
  MockProductSeedKey1791676800000,
  RoleDemoFixtures1791763200000,
  DemoCheckout1791849600000,
  SearchFoundation1791936000000,
  McpOAuth1792022400000,
];
