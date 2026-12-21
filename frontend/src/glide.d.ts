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
