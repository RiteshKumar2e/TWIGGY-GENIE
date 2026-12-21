declare module '@glidejs/glide' {
  export default class Glide {
    constructor(selector: string | HTMLElement, options?: Record<string, unknown>);
    index: number;
    settings: Record<string, unknown>;
    mount(extensions?: Record<string, unknown>): this;
    destroy(): this;
    go(pattern: string): this;
    on(event: string | string[], handler: () => void): this;
  }
}

declare module 'granim' {
  const Granim: new (options: Record<string, unknown>) => { destroy: () => void; pause: () => void; play: () => void };
  export default Granim;
}
