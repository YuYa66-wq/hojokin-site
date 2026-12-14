import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// 公開URL。Cloudflare Pagesで公開したら、環境変数 SITE_URL に https://xxxx.pages.dev を設定する
export default defineConfig({
  site: process.env.SITE_URL || 'https://example.pages.dev',
  integrations: [sitemap()],
});
