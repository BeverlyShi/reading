// Normalize an epubjs href to just the filename portion.
// TOC hrefs, spine hrefs, and location.href can differ in path prefix,
// query string, and fragment — normalization ensures reliable dedup.
export function normalizeHref(href: string): string {
  if (!href) return '';
  const parts = href.split('#')[0].split('?')[0].split('/');
  return parts[parts.length - 1] ?? '';
}
