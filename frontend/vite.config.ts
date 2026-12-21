import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Public pages only. Everything behind sign-in is noindex and kept out of the sitemap.
const PUBLIC_PATHS = ['/', '/signup', '/register', '/login', '/privacy', '/terms'];

/**
 * Emits robots.txt and sitemap.xml, and makes social-preview URLs absolute.
 * All of these need the deployed origin, so it comes from VITE_SITE_URL at build time.
 */
function siteFiles(siteUrl: string | undefined): Plugin {
  const origin = siteUrl?.replace(/\/$/, '');
  return {
    name: 'twiggy-site-files',
    transformIndexHtml(html) {
      return origin
        ? html
            .replaceAll('content="/og-image.png"', `content="${origin}/og-image.png"`)
            .replace(
              '<!--canonical-->',
              `<link rel="canonical" href="${origin}/" />\n    <meta property="og:url" content="${origin}/" />`,
            )
        : html.replace('<!--canonical-->', '');
    },
    generateBundle() {
      const robots = [
        'User-agent: *',
        'Allow: /',
        ...['/genie', '/cart', '/checkout', '/orders', '/profile'].map((p) => `Disallow: ${p}`),
      ];
      if (origin) robots.push('', `Sitemap: ${origin}/sitemap.xml`);
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots.join('\n') + '\n' });
      if (!origin) {
        this.warn('VITE_SITE_URL is not set: skipping sitemap.xml and absolute social-preview URLs.');
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const urls = PUBLIC_PATHS.map(
        (p) => `  <url><loc>${origin}${p}</loc><lastmod>${today}</lastmod></url>`,
      ).join('\n');
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  return {
    plugins: [react(), tailwindcss(), siteFiles(env.VITE_SITE_URL)],
    server: { port: 5173 },
  };
});
