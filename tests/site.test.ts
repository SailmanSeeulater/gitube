import { describe, expect, it } from 'vitest'
import { SITE_HOST, SITE_PAGES, SITE_URL, robotsTxt, sitemapXml } from '../src/site'
import indexHtml from '../index.html?raw'
import aboutHtml from '../about/index.html?raw'
import emptyState from '../src/components/EmptyState.tsx?raw'

const FILES: Record<string, string> = {
  'index.html': indexHtml,
  'about/index.html': aboutHtml,
  'src/components/EmptyState.tsx': emptyState,
}
const page = (file: string) => FILES[file]
const PAGES = [
  { file: 'index.html', path: '/' },
  { file: 'about/index.html', path: '/about/' },
]

describe('site', () => {
  it('names one https origin, with no trailing slash', () => {
    expect(SITE_URL).toMatch(/^https:\/\/[a-z0-9.-]+$/)
    expect(SITE_HOST).toBe(new URL(SITE_URL).host)
  })

  it('lets robots crawl everything and points them at the sitemap', () => {
    expect(robotsTxt()).toBe(`User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`)
  })

  it('lists every page in the sitemap', () => {
    const xml = sitemapXml()
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true)
    for (const path of SITE_PAGES) expect(xml).toContain(`<loc>${SITE_URL}${path}</loc>`)
    expect(xml.match(/<url>/g)).toHaveLength(SITE_PAGES.length)
    expect(sitemapXml('https://example.test', ['/'])).toContain('<loc>https://example.test/</loc>')
  })

  it('has a sitemap entry for each page the build makes, and no more', () => {
    expect([...SITE_PAGES].sort()).toEqual(PAGES.map((p) => p.path).sort())
  })

  describe.each(PAGES)('$file', ({ file, path }) => {
    const html = page(file)

    it('takes its address from src/site.ts, never a hard-coded one', () => {
      expect(html).not.toContain(SITE_HOST)
      expect(html).toContain(`<link rel="canonical" href="__SITE_URL__${path}" />`)
      expect(html).toContain(`<meta property="og:url" content="__SITE_URL__${path}" />`)
    })

    it('has a title, a description of a search-result length, and one h1', () => {
      const title = html.match(/<title>([^<]+)<\/title>/)?.[1] ?? ''
      expect(title.startsWith(path === '/' ? 'gitube' : 'How gitube works')).toBe(true)
      expect(title.length).toBeLessThanOrEqual(65)
      const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1] ?? ''
      expect(description.length).toBeGreaterThanOrEqual(70)
      expect(description.length).toBeLessThanOrEqual(165)
      expect(html.match(/<h1[\s>]/g)).toHaveLength(1)
    })
  })

  it("gives the home page's structured data as valid JSON once the address is filled in", () => {
    const block = page('index.html').match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1]
    expect(block).toBeDefined()
    const data = JSON.parse(block!.replaceAll('__SITE_URL__', SITE_URL))
    const app = data['@graph'].find((node: { '@type': string }) => node['@type'] === 'WebApplication')
    expect(app).toMatchObject({ name: 'gitube', url: `${SITE_URL}/`, isAccessibleForFree: true })
  })

  it('links the start screen to the about page, so crawlers find it', () => {
    expect(page('src/components/EmptyState.tsx')).toContain('href="/about/"')
    expect(page('index.html')).toContain('href="/about/"')
  })
})
