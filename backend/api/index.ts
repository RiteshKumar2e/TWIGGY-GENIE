// Vercel serverless entry: every request is rewritten here (see vercel.json) and served by the Express app.
// The interval order simulator in src/index.ts does not run here; orders advance on read instead (lazySimulator).
import { createApp } from '../src/app.js';

export default createApp();
