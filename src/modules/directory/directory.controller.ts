import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Request,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@utils/decorators/permission.decorator';
import { userRef } from '@utils/ids/external-id';
import { User } from '@usersModule/entities/user.entity';
import { DirectoryError } from './directory-client';
import { DirectorySettingsService } from './directory-settings.service';
import { DirectorySyncService } from './directory-sync.service';

const READ = {
  name: 'admin:settings:read',
  description: 'View system settings',
  resource: 'admin',
};
const EDIT = {
  name: 'admin:settings:edit',
  description: 'Change system settings (LLM connections)',
  resource: 'admin',
};

/** Ошибка каталога → 422 с кодом; текст без пароля. */
const asHttp = (e: unknown): never => {
  if (e instanceof DirectoryError)
    throw new UnprocessableEntityException({
      code: e.code,
      message: e.message,
    });
  throw e;
};

/** Настройки системы → Active Directory: подключение, проверка, запуск и отчёты (directory-sync). */
@ApiBearerAuth()
@ApiTags('Settings')
@Controller({ path: 'admin/directory', version: '1' })
export class DirectoryController {
  constructor(
    private readonly settings: DirectorySettingsService,
    private readonly sync: DirectorySyncService,
  ) {}

  /** Настройки без пароля: только признак `hasPassword`. */
  @Get()
  @Permission(READ)
  async get() {
    const s = await this.settings.get();
    return {
      ...s,
      tlsCaPem: s.tlsCaPem ? s.tlsCaPem : null,
      lastRun: (await this.sync.list(1))[0] ?? null,
    };
  }

  @Put()
  @Permission(EDIT)
  async update(@Body() body: unknown, @Request() req: { user: User }) {
    await this.settings.update(body, userRef(req.user.id));
    return this.get();
  }

  @Post('test')
  @HttpCode(200)
  @Permission(EDIT)
  async test() {
    return this.sync.test().catch(asHttp);
  }

  /** Запуск: 202 с номером; `wait=true` — дождаться отчёта; `confirm` — подтвердить массовое отключение. */
  @Post('sync')
  @HttpCode(202)
  @Permission(EDIT)
  async start(
    @Body() b: { confirm?: unknown; wait?: unknown },
    @Request() req: { user: User },
  ) {
    return this.sync.start(userRef(req.user.id), {
      confirm: b?.confirm === true,
      wait: b?.wait === true,
    });
  }

  @Get('runs')
  @Permission(READ)
  async runs(@Query('limit') limit?: string) {
    return { data: await this.sync.list(Number(limit) || 20) };
  }

  @Get('runs/:id')
  @Permission(READ)
  run(@Param('id', ParseIntPipe) id: number) {
    return this.sync.getOrFail(id);
  }
}
