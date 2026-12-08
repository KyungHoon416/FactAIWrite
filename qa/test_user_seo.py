"""Check the raw documents received by crawlers without executing the application."""
from collections import Counter
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / 'web_starter/static'
ORIGIN = 'https://factaiwrite.web.app'
PUBLIC = {'/', '/pages/about/', '/pages/help/', '/pages/editor/'}


class Head(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.tags = {}
        self.count = Counter()
        self.feed(html.split('</head>')[0])
        self.title = html.split('<title>')[1].split('</title>')[0]
        self.schema = json.loads(html.split('type="application/ld+json">')[1].split('</script>')[0])

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        key = a.get('name') or a.get('property') or a.get('rel')
        if key and tag in {'meta', 'link'}:
            self.count[key] += 1
            self.tags[key] = a.get('content', a.get('href'))


class SeoTests(unittest.TestCase):
    def build(self, **env):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        subprocess.run(['node', 'scripts/build_user_seo.cjs', tmp.name], cwd=ROOT, check=True,
                       env={**os.environ, 'GOOGLE_SITE_VERIFICATION':'', 'NAVER_SITE_VERIFICATION':'', **env})
        return Path(tmp.name)

    def test_static_heads_and_index_policy(self):
        root = self.build()
        docs = sorted(root.rglob('index.html'))
        self.assertEqual(len(docs), 17)
        titles, descriptions = set(), set()
        for doc in docs:
            path = '/' + doc.relative_to(root).as_posix().removesuffix('index.html')
            h = Head(doc.read_text())
            with self.subTest(path=path):
                self.assertEqual(h.tags['robots'], 'index,follow' if path in PUBLIC else 'noindex,nofollow')
                for key in ['canonical', 'og:url']:
                    self.assertEqual(h.tags[key], ORIGIN + path)
                for key in ['og:title', 'twitter:title']:
                    self.assertEqual(h.tags[key], h.title)
                for key in ['og:description', 'twitter:description']:
                    self.assertEqual(h.tags[key], h.tags['description'])
                self.assertEqual(h.tags['og:image'], h.tags['twitter:image'])
                self.assertEqual(h.tags['og:image'], ORIGIN + '/share-card.png')
                self.assertEqual(h.tags['twitter:card'], 'summary_large_image')
                self.assertEqual(h.schema['url'], ORIGIN + path)
                self.assertTrue(all(n == 1 for k,n in h.count.items() if k != 'stylesheet'))
                self.assertNotIn('google-site-verification', h.tags)
                titles.add(h.title)
                descriptions.add(h.tags['description'])
        self.assertEqual(len(titles), len(docs))
        self.assertEqual(len(descriptions), len(docs))
        for name in ['index.html', 'sitemap.xml', 'robots.txt']:
            self.assertEqual((root / name).read_bytes(), (STATIC / name).read_bytes())

    def test_sitemap_and_share_asset(self):
        root = self.build()
        locs = ET.parse(root / 'sitemap.xml').findall('.//{*}loc')
        self.assertEqual({el.text for el in locs}, {ORIGIN + p for p in PUBLIC})
        self.assertIn(ORIGIN + '/sitemap.xml', (root / 'robots.txt').read_text())
        png = (STATIC / 'share-card.png').read_bytes()
        self.assertEqual(png[:8], b'\x89PNG\r\n\x1a\n')
        self.assertEqual(struct.unpack('>II', png[16:24]), (1200, 630))
        ET.parse(STATIC / 'favicon.svg')

    def test_verification_is_optional_and_home_only(self):
        root = self.build(GOOGLE_SITE_VERIFICATION='google-test', NAVER_SITE_VERIFICATION='naver-test')
        h = Head((root / 'index.html').read_text())
        self.assertEqual(h.tags['google-site-verification'], 'google-test')
        self.assertEqual(h.tags['naver-site-verification'], 'naver-test')
        private = Head((root / 'pages/login/index.html').read_text())
        self.assertNotIn('google-site-verification', private.tags)
        self.assertNotIn('naver-site-verification', private.tags)
