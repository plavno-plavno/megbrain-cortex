import { PipeTransform, Injectable, ArgumentMetadata } from '@nestjs/common';
import { extractFilterValues, type OutFilter } from '@utils/api-filter-helper';
@Injectable()
export class FilterPipe implements PipeTransform {
  transform(value: any, metadata: ArgumentMetadata) {
    if (metadata.type == 'query') {
      const filter: OutFilter = extractFilterValues(value);
      return filter;
    }
    return value;
  }
}
