// src/web/core/events.js: Centralized Event Delegation eliminating all inline onclick/onchange/oninput attributes.
const handlers = new Map();
const lazyLoaders = new Map();
let initialized = false;

export function registerActions(map) {
  for (const [name, fn] of Object.entries(map)) {
    handlers.set(name, fn);
  }
}

/**
 * Register a prefix -> async module loader so clicking any button for a lazily-loaded
 * view automatically imports its module before invoking the action.
 */
export function registerLazyActionPrefix(prefix, loaderFn) {
  lazyLoaders.set(prefix, loaderFn);
}

async function resolveAction(actionName) {
  if (handlers.has(actionName)) return handlers.get(actionName);
  for (const [prefix, loader] of lazyLoaders.entries()) {
    if (actionName.startsWith(prefix)) {
      await loader();
      if (handlers.has(actionName)) return handlers.get(actionName);
    }
  }
  return null;
}

async function dispatch(actionName, el, event) {
  if (!actionName) return;
  const fn = await resolveAction(actionName);
  if (typeof fn === 'function') {
    try {
      await fn(el, event);
    } catch (err) {
      console.error(`[action:${actionName}] error:`, err);
    }
  }
}

export function initEventDelegation() {
  if (initialized) return;
  initialized = true;

  document.addEventListener('click', (e) => {
    const stopEl = e.target.closest('[data-stop="1"]');
    const target = e.target.closest('[data-action]');
    if (!target) return;
    // If click originated inside a [data-stop="1"] container that sits INSIDE the action element, ignore outer action
    if (stopEl && target.contains(stopEl) && stopEl !== target) return;
    dispatch(target.getAttribute('data-action'), target, e);
  });

  document.addEventListener('change', (e) => {
    const target = e.target.closest('[data-change]');
    if (!target) return;
    dispatch(target.getAttribute('data-change'), target, e);
  });

  document.addEventListener('input', (e) => {
    const target = e.target.closest('[data-input]');
    if (!target) return;
    dispatch(target.getAttribute('data-input'), target, e);
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target.closest('[data-enter], [data-keydown]');
    if (!target) return;
    const enterAction = target.getAttribute('data-enter');
    if (enterAction && e.key === 'Enter') {
      e.preventDefault();
      dispatch(enterAction, target, e);
      return;
    }
    const kdAction = target.getAttribute('data-keydown');
    if (kdAction) {
      dispatch(kdAction, target, e);
    }
  });
}
