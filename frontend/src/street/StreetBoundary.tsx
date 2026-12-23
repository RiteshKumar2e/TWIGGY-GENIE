import { Component, type ReactNode } from 'react';

/**
 * Keeps a failure inside the 3D street view from taking the tracking page down: the route map, status
 * and ETA stay live, with a short message and a way back to the map.
 */
export class StreetBoundary extends Component<{ children: ReactNode; onClose: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    console.error('Street view failed:', err);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="absolute inset-x-3 top-14 z-20 mx-auto flex max-w-md items-center gap-3 rounded-lg border border-danger/25 bg-surface p-3 text-xs text-danger shadow" role="alert">
        <span className="flex-1">The 3D street view stopped working. The route map below stays live.</span>
        <button type="button" onClick={() => this.setState({ failed: false })} className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle">
          Retry
        </button>
        <button type="button" onClick={this.props.onClose} className="rounded-md border border-line px-2.5 py-1 font-medium text-ink hover:bg-subtle">
          Close
        </button>
      </div>
    );
  }
}
