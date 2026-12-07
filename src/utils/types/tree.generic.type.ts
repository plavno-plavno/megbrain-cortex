export type Tree<T> = T & {
  children?: T[];
};
