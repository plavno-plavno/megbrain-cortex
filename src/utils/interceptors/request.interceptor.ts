import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
type TransitionType = NonNullable<'query' | 'body' | 'params'>;

export const REQUEST_CONTEXT = 'requestData';

@Injectable()
export class InjectUserRequestInterceptor implements NestInterceptor {
  constructor(
    private srcType: TransitionType = 'params',
    private dstType: TransitionType = 'body',
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    request[this.dstType][REQUEST_CONTEXT] = request[this.srcType];
    return next.handle();
  }
}
