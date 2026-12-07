import { HttpException, HttpStatus } from '@nestjs/common';
import { type EntityCondition } from '@utils/types/entity-condition.type';
import { Between, Equal, In, Like } from 'typeorm';

export interface Filter {
  [key: string]: string[];
}

export interface OrderData {
  [key: string]: SqlOrder;
}

export interface OutFilter {
  filterData: any[];
  orderData: OrderData;
  [key: string]: any;
}

export enum SqlOrder {
  Asc = 'asc',
  Desc = 'desc',
}

class WhereTransformsObject {
  static eq(item) {
    return Equal(item[2]);
  }

  static between(item) {
    const value = item[2].split(',');
    return Between(value[0], value[1]);
  }

  static contains(item) {
    return Like(`%${item[2]}%`);
  }

  static in(item) {
    const value = item[2].split(',');
    return In(value);
  }
}

export function transformToWhere(filterValues, entity) {
  const and: EntityCondition<typeof entity> = {};
  const or: EntityCondition<typeof entity>[] = [];
  for (const [fieldName, condition, value] of filterValues) {
    const equa: any[] = [];
    if (fieldName.indexOf('|') !== -1) {
      const names = fieldName.split('|');
      for (const name of names) {
        equa.push({
          [name]:
            typeof WhereTransformsObject[condition] == 'function'
              ? WhereTransformsObject[condition]([fieldName, condition, value])
              : value,
        });
      }
      or.push(equa);
    } else {
      and[fieldName] =
        typeof WhereTransformsObject[condition] == 'function'
          ? WhereTransformsObject[condition]([fieldName, condition, value])
          : value;
    }
  }

  const response = or.length ? [and, ...or] : and;

  return response;
}
export function transformToObject(filterValues: OutFilter) {
  const { filterData, ...rest } = filterValues;
  const filterObject: Filter = {};
  if (filterData && filterData.length) {
    for (const [fieldName, condition, value] of filterData) {
      filterObject[fieldName] = [condition, value];
    }
    return { ...filterObject, ...rest };
  }
  return filterData;
}

export function extractFilterValues(filterObject: any): OutFilter {
  const extractedValues: OutFilter = { filterData: [], orderData: {} };

  Object.keys(filterObject).forEach((key) => {
    const filterMatch = key.match(/^filter(\[(.*)\])?(\[(.*)\])$/);
    const orderMatch = key.match(/^order(\[(.*)\])?(\[(.*)\])$/);

    if (filterMatch) {
      const [, , key1, , key2] = filterMatch;
      const value = filterObject[key];

      if (key1 || key2) {
        extractedValues.filterData.push([key1 || key2, key2 ?? 'equal', value]);
      }
    } else if (orderMatch) {
      const [, , , , key1] = orderMatch;
      const value = filterObject[key];
      if (value !== SqlOrder.Asc && value !== SqlOrder.Desc) {
        throw new HttpException(
          {
            status: HttpStatus.BAD_REQUEST,
            errors: {
              value: 'Order value should be asc or desc',
            },
          },
          HttpStatus.BAD_REQUEST,
        );
      }
      if (key1) {
        extractedValues.orderData[key1] = value;
      }
    } else {
      extractedValues[key] = filterObject[key];
    }
  });
  return extractedValues;
}

export function transformToBuilderWhere(filterValues, tableName) {
  const andList: any[] = [];
  for (const [fieldName, condition, value] of filterValues) {
    const result =
      typeof WhereBuilderTransformsObject[condition] == 'function'
        ? WhereBuilderTransformsObject[condition]([
            fieldName,
            condition,
            value,
            tableName,
          ])
        : value;
    andList.push(result);
  }
  return andList.map((i) => `(${i})`).join(' AND ');
}

class WhereBuilderTransformsObject {
  static eq(item) {
    return `${item[3]}.${item[0]} = '${item[2]}'`;
  }

  static between(item) {
    const value = item[2].split(',');
    return `${item[3]}.${item[0]} between '${value[0]}' and '${value[1]}'`;
  }

  static contains(item) {
    return `${item[3]}.${item[0]} like '%${item[2]}%'`;
  }

  static in(item) {
    const value = item[2].map((i) => `'${i}'`);
    return `${item[3]}.${item[0]} in (${value})`;
  }
}
