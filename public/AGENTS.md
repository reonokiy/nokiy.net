# nokiy.net

This is reonokiy's personal website, with writing and photos.
Canonical origin: https://nokiy.net

## Reading the site

Request any page at its normal URL with `Accept: text/markdown` to read its
Markdown representation. HTML is returned by default. No JavaScript execution
is needed to read the content.

```sh
curl -H 'Accept: text/markdown' https://nokiy.net/posts/home-network
```

Use the same canonical page URL when linking or citing an article; do not append
`.md` to article URLs. Missing pages return HTTP 404.

Markdown pages start with YAML frontmatter: `title`, the canonical page `url`,
and `links` entries containing `rel`, `label`, and a site-relative `url`.
Use `navigation` links to find site sections and `up` to return to the parent
page. Resolve relative links against the page URL. Links within the article
remain in the body. Markdown comes from the content source; page dates, reading
times and other interface labels are not part of the body.
Feeds such as `/feed.xml` retain their own format.

This guide is available directly at https://nokiy.net/AGENTS.md as UTF-8 Markdown,
without a special request header.

## Finding content

- [Home and author information](https://nokiy.net/)
- [Writing](https://nokiy.net/posts)
- [Photos](https://nokiy.net/photos)
- [RSS feed](https://nokiy.net/feed.xml)
- [Sitemap](https://nokiy.net/sitemap.xml)

Follow the current index, feed or sitemap to discover published content.
Preserve article titles, dates, code blocks and source links when summarizing.
Link back to the original page and distinguish the author's words from your
own interpretation.

Blog combines repository articles with published documents from Outline.
Outline article URLs use `/posts/<UUID>` and stay stable across title changes.
Source Markdown is also available at `/api/documents/<UUID>/raw`. Outline content updates at runtime; consult
the current Blog index for publication status rather than cached old URLs.
