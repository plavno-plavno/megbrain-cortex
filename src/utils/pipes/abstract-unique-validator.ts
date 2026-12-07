import {
  ValidationArguments,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  Connection,
  EntitySchema,
  FindOptionsWhere,
  ObjectType,
} from 'typeorm';

/**
 * unique validation arguments
 */
export interface UniqueValidationArguments<E> extends ValidationArguments {
  constraints: [
    ObjectType<E> | EntitySchema<E> | string,
    (
      | ((validationArguments: ValidationArguments) => FindOptionsWhere<E>)
      | keyof E
    ),
  ];
}

/**
 * abstract class to validate unique
 */
export abstract class AbstractUniqueValidator
  implements ValidatorConstraintInterface
{
  protected constructor(protected readonly connection: Connection) {}

  /**
   * validate method to validate provided condition
   * @param value
   * @param args
   */
  public async validate<E>(value: string, args: UniqueValidationArguments<E>) {
    const [EntityClass, findCondition = args.property] = args.constraints;

    // A blank value is not a collision with anything, and there is nothing to
    // count. It used to be counted anyway: the key was dropped from the where,
    // so the count was of the whole table and every absent field came back
    // "already exists". POST /roles without a name answered 422 saying the
    // name was taken. Whether a required field may be absent is the business
    // of @IsNotEmpty, which runs beside this one and says so plainly.
    //
    // Only for the default condition. A custom function builds its own
    // criteria and may legitimately not depend on this value at all.
    if (
      typeof findCondition !== 'function' &&
      (value === undefined || value === null || value === '')
    ) {
      return true;
    }

    return (
      (await this.connection.getRepository(EntityClass).count({
        where:
          typeof findCondition === 'function'
            ? findCondition(args)
            : {
                [findCondition || args.property]: value,
              },
      })) <= 0
    );
  }

  /**
   * default message
   * @param args
   */
  public defaultMessage(args: ValidationArguments) {
    return `${args.property} '${args.value}' already exists`;
  }
}
