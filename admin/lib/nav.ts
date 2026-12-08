/** Переход внутри консоли без перезагрузки: адрес меняется, консоль перечитывает раздел. */
export function navigate(path: string) {
  if (window.location.pathname !== path) window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
