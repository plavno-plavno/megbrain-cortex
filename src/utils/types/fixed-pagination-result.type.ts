export type FixedPaginationResultType<T> = Readonly<{
  data: T[];
  total: number;
  limit: number;
  page: number;
}>;
