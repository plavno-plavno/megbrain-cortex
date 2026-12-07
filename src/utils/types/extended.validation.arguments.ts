import { ValidationArguments } from 'class-validator';

export interface ExtendedValidationArguments extends ValidationArguments {
  requestData: any;
}
