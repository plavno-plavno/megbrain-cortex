import { REQUEST } from '@nestjs/core';
import { Inject, Injectable, Scope } from '@nestjs/common';
import { type FastifyRequest } from 'fastify';
import { User } from '@usersModule/entities/user.entity';
@Injectable({ scope: Scope.REQUEST })
export class CurrentUserService {
  constructor(@Inject(REQUEST) private readonly request: FastifyRequest) {}
  public user() {
    return this.request['user'] as unknown as User;
  }
}
