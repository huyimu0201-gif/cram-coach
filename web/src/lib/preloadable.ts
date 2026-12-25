import { createElement, lazy, useState, type ComponentType, type ComponentProps } from 'react';

/**
 * A new React.lazy boundary suspends even for an already downloaded module.
 * Reuse the resolved component on a warm mount. Pin that choice until unmount
 * so finishing a preload can never reset active forms or overlay transitions.
 */
export function preloadable<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  type P = ComponentProps<T>;
  let ready: T | undefined;
  let pending: ReturnType<typeof load> | undefined;
  function resolve() {
    return pending ??= load().then(module => {
      ready = module.default;
      return module;
    }, error => {
      pending = undefined;
      throw error;
    });
  }
  const Lazy = lazy(resolve);
  function Boundary(props: P) {
    const [Component] = useState<ComponentType<P>>(() => ready ?? Lazy as ComponentType<P>);
    return createElement(Component, props as P & React.Attributes);
  }
  return Object.assign(Boundary, {
    preload() { if (!pending) void resolve().catch(() => {}); },
  });
}
