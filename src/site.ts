/**
 * Where gitube lives. The page's canonical link, its share cards, robots.txt, the sitemap, the
 * analytics domain and the footer of saved posters all come from here, so a move to another
 * domain starts with this line (DEPLOY.md, "Moving to another domain").
 *
 * Pure, so vite.config.ts can import it.
 */
export const SITE_URL = 'https://gitube.latesailor.dev'

/** SITE_URL's host, as printed on posters and counted by analytics: 'gitube.latesailor.dev' */
export const SITE_HOST = new URL(SITE_URL).host

/** The pages search engines should know about, as paths under SITE_URL. */
export const SITE_PAGES: readonly string[] = ['/', '/about/', '/privacy/']

/** robots.txt: everything may be crawled, and the sitemap is here. */
export function robotsTxt(siteUrl: string = SITE_URL): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`
}

/** sitemap.xml for SITE_PAGES. No lastmod: a build date would claim changes that did not happen. */
export function sitemapXml(siteUrl: string = SITE_URL, pages: readonly string[] = SITE_PAGES): string {
  const urls = pages.map((path) => `  <url><loc>${siteUrl}${path}</loc></url>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
}
