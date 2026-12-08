// Build the HTML that link previews and crawlers receive without executing JavaScript.
const fs = require('node:fs');
const path = require('node:path');
const seo = require('../web_starter/static/seo.js');
const root = path.resolve(__dirname, '../web_starter/static');
const dst = path.resolve(process.argv[2] || root);
const escape = s => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const tag = (attr, key, value) => `<meta ${attr}="${key}" content="${escape(value)}">`;
const template = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function write(file, value) {
  const target = path.join(dst, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, value);
}
for (const id of Object.keys(seo.pages)) {
  const m = seo.metadata(id);
  const head = [`<title>${escape(m.title)}</title>`, `<link rel="canonical" href="${m.url}">`,
    ...Object.entries(m.names).map(([k,v]) => tag('name', k, v)),
    ...Object.entries(m.properties).map(([k,v]) => tag('property', k, v)),
    `<script id="page-schema" type="application/ld+json">${JSON.stringify(m.schema).replaceAll('<', '\\u003c')}</script>`];
  if (id === 'home') {
    for (const [name, variable] of [['google-site-verification','GOOGLE_SITE_VERIFICATION'], ['naver-site-verification','NAVER_SITE_VERIFICATION']]) {
      if (process.env[variable]) head.push(tag('name', name, process.env[variable]));
    }
  }
  const links = seo.publicPages.map(key => `<a href="${seo.path(key)}">${escape(seo.pages[key][0])}</a>`).join(' · ');
  const html = template.replace(/<div id="editor-view"(?: hidden)?>/,
    ['editor', 'result'].includes(id) ? '<div id="editor-view">' : '<div id="editor-view" hidden>')
    .replace(/<!-- SEO -->[\s\S]*?<!-- \/SEO -->/, () => '<!-- SEO -->\n' + head.join('\n') + '\n<!-- /SEO -->')
    .replace(/<noscript id="page-intro">[\s\S]*?<\/noscript>/, () => `<noscript id="page-intro"><h1>${escape(seo.pages[id][0])}</h1><p>${escape(m.description)}</p><nav aria-label="공개 화면">${links}</nav><p>문서 편집과 계정 기능을 사용하려면 자바스크립트를 켜 주세요.</p></noscript>`);
  write(seo.path(id).slice(1) + 'index.html', html);
}
write('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  seo.publicPages.map(id => `  <url><loc>${seo.origin}${seo.path(id)}</loc></url>`).join('\n') + '\n</urlset>\n');
write('robots.txt', `User-agent: *\nDisallow: /api/\n\nSitemap: ${seo.origin}/sitemap.xml\n`);
