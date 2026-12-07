import { Injectable } from '@nestjs/common';
import { Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { PermissionEntity } from './entities/permission.entity';
import { DeleteRecordResponseDto } from '@utils/dto/delete-record-response.dto';
import { ServiceAbstract } from '@utils/abstracts/serviceAbstract';
import { ModuleRef } from '@nestjs/core';

@Injectable()
export class PermissionsService extends ServiceAbstract<PermissionEntity> {
  constructor(
    @InjectRepository(PermissionEntity)
    public repository: Repository<PermissionEntity>,
    protected moduleRef: ModuleRef,
  ) {
    super(moduleRef);
    this.logger.setContext('PermissionsService');
  }

  /**
   * Get all Permissions Resources
   */
  async findResources(): Promise<string[]> {
    const permissionResources = await this.repository
      .createQueryBuilder('permission')
      .select('permission.resource')
      .distinct(true)
      .getRawMany();
    return permissionResources.map((item) => item.permission_resource);
  }

  /**
   * Remove permission by id
   * @param id
   */
  async remove(id: number): Promise<DeleteRecordResponseDto> {
    const res = await this.repository.delete({ id });
    return { amountDeleted: res.affected || 0 };
  }
}
