import { WorkspaceActions } from './workspace-actions.service';
import {
  Body,
  Post,
  Controller,
  Get,
  Param,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { SpacesService } from './spaces.service';

/** Internal spaces API for Gateway and `megabrain-core` workers. */
@ApiTags('Internal')
@Controller({ path: 'internal/v1', version: VERSION_NEUTRAL })
export class InternalSpacesController {
  constructor(
    private readonly spaces: SpacesService,
    private readonly actions: WorkspaceActions,
  ) {}

  @Post('workspace/actions')
  @Internal('internal:runtime')
  runAction(@Body() raw: unknown) {
    return this.actions.run(raw);
  }

  @Get('spaces/:id')
  @Internal('internal:runtime')
  @ApiOperation({ summary: 'Метаданные и ростер пространства для runtime' })
  @ApiParam({ name: 'id', type: String })
  getSpace(@Param('id') id: string) {
    return this.spaces.internalGetSpace(id);
  }

  @Get('spaces/:id/members/:userId')
  @Internal('internal:runtime')
  @ApiOperation({
    summary:
      'Проверка членства и выпуск короткоживущего space-member токена для Gateway',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiParam({ name: 'userId', type: String })
  getMember(@Param('id') id: string, @Param('userId') userId: string) {
    return this.spaces.internalGetMember(id, userId);
  }

  @Get('users/:userId/spaces')
  @Internal('internal:runtime')
  @ApiOperation({ summary: 'Список совместных пространств пользователя' })
  @ApiParam({ name: 'userId', type: String })
  listUserSpaces(@Param('userId') userId: string) {
    return this.spaces.internalListUserSpaces(userId);
  }
}
