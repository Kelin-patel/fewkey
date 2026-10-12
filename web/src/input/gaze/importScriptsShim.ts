/**
 * MediaPipe tasks-vision (bundled inside webeyetrack) loads its WASM glue with importScripts()
 * when it runs in a worker. Module workers forbid importScripts(), so emulate it with a
 * synchronous XHR (allowed in workers) plus an indirect eval, which runs the script in the
 * global scope just as importScripts() would.
 *
 * This must be the FIRST import of the worker. Verified in Vite 8 dev and production builds
 * (docs/research/webeyetrack.md §1.5–1.6).
 */
interface ShimScope {
  importScripts?: (...urls: (string | URL)[]) => void;
}

const scope = self as unknown as ShimScope;

try {
  // A no-op in a classic worker; throws a TypeError in a module worker.
  scope.importScripts?.call(scope);
} catch {
  scope.importScripts = (...urls: (string | URL)[]) => {
    for (const url of urls) {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', String(url), false);
      xhr.send();
      if (xhr.status !== 200) throw new Error(`importScripts shim: HTTP ${xhr.status} for ${String(url)}`);
      // Indirect eval is the point of this shim: it is how importScripts() runs a classic script.
      // eslint-disable-next-line no-eval
      (0, eval)(xhr.responseText);
    }
  };
}

export {};
