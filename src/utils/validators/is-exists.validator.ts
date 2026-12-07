import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { DataSource, In } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';
import { Injectable } from '@nestjs/common';
import { ExtendedValidationArguments } from '@utils/types/extended.validation.arguments';

@Injectable()
@ValidatorConstraint({ name: 'IsExist', async: true })
export class IsExist implements ValidatorConstraintInterface {
  constructor(
    @InjectDataSource()
    private dataSource: DataSource,
  ) {}

  async validate(
    value: unknown,
    validationArguments: ExtendedValidationArguments,
  ) {
    const repository = validationArguments.constraints[0];
    const pathToProperty = validationArguments.constraints[1];
    const property = pathToProperty ?? validationArguments.property;
    const extractId = (item: any) =>
      pathToProperty ? item?.[pathToProperty] : item;
    // An empty/blank id is never a valid reference; querying with it (e.g. a
    // "" against a uuid column) would throw at the DB layer.
    const isBlank = (id: any) => id === undefined || id === null || id === '';

    if (Array.isArray(value)) {
      if (value.length === 0) return true;
      const ids = value.map(extractId);
      if (ids.some(isBlank)) return false;
      const found = await this.dataSource
        .getRepository(repository)
        .findBy({ [property]: In(ids) } as any);
      return found.length === ids.length;
    }

    const id = extractId(value);
    if (isBlank(id)) return false;

    const entity: unknown = await this.dataSource
      .getRepository(repository)
      .findOne({
        where: {
          [property]: id,
        },
      });

    return Boolean(entity);
  }
}
