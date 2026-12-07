import { type EntityCondition } from './entity-condition.type';

export type FindOptions<T> = {
  where: EntityCondition<T>[] | EntityCondition<T>;
};
