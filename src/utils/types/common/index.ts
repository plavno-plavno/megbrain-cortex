import { HttpStatus } from '@nestjs/common';

//enum
import { ResponseActionsEnum } from 'src/utils/enum';

export enum OperatingMode {
  COMMAND = 'COMMAND',
  HTTP = 'HTTP',
}
export class GlobalData {
  static mode: OperatingMode;
}

export interface UserAccessInterface {
  userAccess: boolean;
}

export interface CommonArgumentsInterface<T> {
  status: HttpStatus;
  condition?: ResponseActionsEnum;
  description: string;
  example: T;
}

export interface CommonResponseInterface<T> {
  status: HttpStatus;
  description: string;
  schema: {
    example: T;
  };
}
export type CommonResponseType = (
  args: CommonArgumentsInterface<unknown>,
) => CommonResponseInterface<unknown>;

export type AssocType = {
  [key: string]: any;
};

export enum PaySystemEnum {
  PAYPAL = 'paypal',
  STRIPE = 'stripe',
}
