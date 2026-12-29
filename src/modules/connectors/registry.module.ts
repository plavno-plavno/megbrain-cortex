import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Request,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { SpacesModule } from '@modules/spaces/spaces.module';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { RegistryService } from './registry.service';

const manage = () =>
  Permission({
    name: 'admin:connectors:manage',
    description: 'Manage Telegram policies and consent evidence',
    resource: 'admin',
  });
type Actor = { user: { id: number } };

@Controller({ path: '/admin/connectors', version: '1' })
export class ConnectorAdminController {
  constructor(private readonly registry: RegistryService) {}
  @Get()
  @manage()
  async list() {
    return {
      locked: this.registry.locked,
      policy: await this.registry.settings(),
      sources: await this.registry.catalog(),
    };
  }
  @Put('policy')
  @manage()
  policy(@Request() req: Actor, @Body() body: unknown) {
    return this.registry.configure(userRef(req.user.id), body);
  }
  @Post(':id/approve')
  @manage()
  approve(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.registry.review(userRef(req.user.id), id, body);
  }
  @Delete(':id/permit')
  @manage()
  revoke(@Request() req: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.registry.review(userRef(req.user.id), id, null);
  }
}
@Controller({ path: 'internal/v1/connectors', version: VERSION_NEUTRAL })
export class InternalConnectorsController {
  constructor(private readonly registry: RegistryService) {}
  @Post()
  @Internal('internal:connectors')
  execute(@Body() body: unknown) {
    return this.registry.execute(body);
  }
}
@Module({
  imports: [SpacesModule],
  providers: [RegistryService],
  controllers: [ConnectorAdminController, InternalConnectorsController],
})
export class RegistryModule {}
