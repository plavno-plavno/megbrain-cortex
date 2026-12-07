import { ValidationError, ValidationPipe } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';

/**
 * The validation the application's global pipe does not do for message
 * handlers.
 *
 * connectMicroservice is called without inheritAppConfig, so nothing global —
 * pipes, interceptors, guards — reaches a @MessagePattern. A DTO type on the
 * payload is erased at compile time, which leaves the handler taking whatever
 * arrived. This puts the DTO's rules back in front of the two handlers that
 * have one.
 *
 * It refuses unknown properties rather than stripping them: a caller asking
 * for something the contract does not offer should hear so, instead of being
 * answered with less than it asked for and finding out later.
 *
 * The failure is raised as an RpcException so the publisher receives what was
 * wrong with its payload. A plain BadRequestException reaches the caller as
 * "Internal server error", which says nothing to a service in another
 * repository.
 */
// Walks nested failures as well, so a payload rejected inside `relations` is
// told which property was the problem rather than that the object as a whole
// was wrong.
const describeErrors = (errors: ValidationError[], path = ''): string[] =>
  errors.flatMap((error) => {
    const property = path ? `${path}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {});
    const nested = describeErrors(error.children ?? [], property);
    return own.length || nested.length
      ? [...own, ...nested]
      : [`${property} is invalid`];
  });

export const rpcValidationPipe = () =>
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    exceptionFactory: (errors: ValidationError[]) =>
      new RpcException(
        `Invalid message payload: ${describeErrors(errors).join('; ')}`,
      ),
  });
