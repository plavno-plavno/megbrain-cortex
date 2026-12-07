import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SeedModule } from './seed.module';
import { StatusSeedService } from './status/status-seed.service';
import { UserSeedService } from './user/user-seed.service';
import { PermissionSeedService } from './permissions/permissions-seed.service';
import { RolesSeedService } from './roles/roles-seed.service';
import { OrganizationSeedService } from '@database/seeds/organizations/organizations.service';

/** Сиды установки: статусы, права, роли, организация клиента, оператор платформы. */
export async function runSeeds(app: INestApplicationContext): Promise<void> {
  await app.get(StatusSeedService).run();
  await app.get(PermissionSeedService).run();
  await app.get(RolesSeedService).run();
  await app.get(OrganizationSeedService).run();
  await app.get(UserSeedService).run();
}

if (require.main === module) {
  void (async () => {
    const app = await NestFactory.createApplicationContext(SeedModule);
    await runSeeds(app);
    await app.close();
  })();
}
