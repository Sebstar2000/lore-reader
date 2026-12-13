// SPDX-License-Identifier: AGPL-3.0-only
// Mount a component into a fresh container for a component test (WEB-57).
import { flushSync, mount, unmount, type Component } from "svelte";

export function render<P extends Record<string, unknown>>(
  component: Component<P>,
  props: P,
): { container: HTMLElement; destroy: () => void } {
  const container = document.createElement("div");
  document.body.append(container);
  const instance = mount(component, { target: container, props });
  flushSync();
  return {
    container,
    destroy: () => {
      void unmount(instance);
      container.remove();
    },
  };
}
