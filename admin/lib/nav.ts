/** In-console navigation without page reload: URL updates and the console reloads the section. */
export function navigate(path: string) {
  if (window.location.pathname !== path) window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
