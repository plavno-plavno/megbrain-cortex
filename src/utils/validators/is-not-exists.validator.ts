import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { DataSource } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ExtendedValidationArguments } from '@utils/types/extended.validation.arguments';
import { REQUEST_CONTEXT } from '@utils/interceptors/request.interceptor';

type ValidationEntity =
  | {
      id?: number | string;
      requestData?: any;
    }
  | undefined;

@Injectable()
@ValidatorConstraint({ name: 'IsNotExist', async: true })
export class IsNotExist implements ValidatorConstraintInterface {
  constructor(
    @InjectDataSource()
    private dataSource: DataSource,
  ) {}

  async validate(
    value: string,
    validationArguments: ExtendedValidationArguments,
  ) {
    const repository = validationArguments.constraints[0] as string;
    const currentValue = validationArguments.object as ValidationEntity;

    // A blank value conflicts with nothing, so there is nothing to look up —
    // the same guard IsExist carries, read the other way round: it answers
    // false for a blank reference, this answers true for a blank claim.
    //
    // Without it the query ran with `{ [property]: undefined }`, TypeORM
    // dropped the key and findOne returned the first row of the table, so a
    // request that simply omitted the field was told the value was already
    // taken. POST /roles with no name, POST /organizations with no domain and
    // two more answered 422 for that reason rather than because the field is
    // required — the right status by accident, with a misleading message.
    // Rejecting an absent required field is @IsNotEmpty's job, and it says so.
    if (value === undefined || value === null || value === '') {
      return true;
    }

    const entity = (await this.dataSource.getRepository(repository).findOne({
      where: {
        [validationArguments.property]: value,
      },
    })) as ValidationEntity;

    if (currentValue?.hasOwnProperty('id')) {
      if (entity?.id === currentValue?.id) {
        return true;
      }
    }

    if (currentValue?.hasOwnProperty(REQUEST_CONTEXT)) {
      if (entity?.id == currentValue[REQUEST_CONTEXT].id) {
        return true;
      }
    }

    return !entity;
  }
}
