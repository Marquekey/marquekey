import { blogPosts } from "../../blog/blog.posts.ts";
import { SITE_ORIGIN } from "../../infra/site.config.ts";

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function GET() {
  const items = blogPosts
    .map(
      (post) =>
        `<item><title>${escapeXml(post.title)}</title><link>${SITE_ORIGIN}/blog/${post.slug}</link><guid>${SITE_ORIGIN}/blog/${post.slug}</guid><pubDate>${new Date(`${post.publishedAt}T00:00:00Z`).toUTCString()}</pubDate><description>${escapeXml(post.description)}</description></item>`,
    )
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>marquekey blog</title><link>${SITE_ORIGIN}/blog</link><description>News and notes from the marquekey project.</description>${items}</channel></rss>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
}
