import { Component, type ReactNode } from 'react';

let webgl: boolean | null = null;
/**
 * Can this browser create the WebGL2 context three.js (and the 3D street) needs? Probed once on a
 * throwaway canvas whose context is released straight away. Lives here (not in the lazy scene chunk)
 * so the tracking page can decide before downloading any 3D code.
 */
export function webglAvailable(): boolean {
  if (webgl !== null) return webgl;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    webgl = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl = false;
  }
  return webgl;
}

/**
 * Keeps a failure inside the 3D street view (a render error, or its code chunk failing to download)
 * from taking the tracking page down: the route map, status and ETA stay live, with a short message,
 * Retry (which also re-requests a chunk that failed to load) and a way back to the map.
 */
export class StreetBoundary extends Component<{ children: ReactNode; onClose: () => void; onRetry?: () => void }, { failed: boolean; chunk: boolean }> {
  state = { failed: false, chunk: false };

  static getDerivedStateFromError(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { failed: true, chunk: /dynamically imported module|Failed to fetch|Importing a module script failed|error loading/i.test(msg) };
  }

  componentDidCatch(err: unknown) {
    console.error('Street view failed:', err);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="absolute inset-x-3 top-14 z-20 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-lg border border-danger/25 bg-surface p-3 text-xs text-danger shadow" role="alert">
        <span className="min-w-40 flex-1">{this.state.chunk ? 'The 3D street view could not be downloaded.' : 'The 3D street view stopped working.'} The route map below stays live.</span>
        <button
          type="button"
          onClick={() => {
            this.props.onRetry?.();
            this.setState({ failed: false, chunk: false });
          }}
          className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11"
        >
          Retry
        </button>
        <button type="button" onClick={this.props.onClose} className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle pointer-coarse:min-h-11">
          Route overview
        </button>
      </div>
    );
  }
}
