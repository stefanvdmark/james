import sanitizeHtml from "sanitize-html";

export interface SanitizeOptions {
  /** Origins images may be loaded from (must match the CSP img-src). Same-origin paths are always allowed. */
  imageOrigins: string[];
}

function allowedImage(src: string, origins: string[]): boolean {
  if (src.startsWith("/") && !src.startsWith("//")) return true;
  try {
    const u = new URL(src);
    return (u.protocol === "https:" || u.protocol === "http:") && origins.includes(u.origin);
  } catch {
    return false;
  }
}

/**
 * Allow-list sanitiser for CMS and file content. Everything not listed is removed:
 * scripts, styles, event handlers, iframes, forms and inline SVG never reach the page.
 * The page has a single <h1> (the title), so content headings are shifted to start at <h2>.
 */
export function sanitizeContent(html: string, opts: SanitizeOptions): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "p", "br", "hr", "h2", "h3", "h4", "strong", "b", "em", "i", "u", "s", "code", "pre", "blockquote",
      "ul", "ol", "li", "a", "figure", "figcaption", "img", "table", "thead", "tbody", "tr", "th", "td", "sup", "sub",
    ],
    allowedAttributes: {
      a: ["href", "title", "rel"],
      img: ["src", "alt", "width", "height", "title", "loading", "decoding"],
      th: ["scope"],
      ol: ["start"],
    },
    allowedSchemes: ["https", "http", "mailto"],
    allowedSchemesByTag: { img: ["https", "http"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      h1: "h2",
      h5: "h4",
      h6: "h4",
      a: (tagName, attribs) => {
        const href = attribs.href ?? "";
        const external = /^https?:\/\//i.test(href);
        return {
          tagName,
          // Never trust a rel value from content; set it ourselves for external links.
          attribs: external ? { href, ...(attribs.title ? { title: attribs.title } : {}), rel: "noopener noreferrer nofollow" } : { href, ...(attribs.title ? { title: attribs.title } : {}) },
        };
      },
      img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, alt: attribs.alt ?? "", loading: "lazy", decoding: "async" } }),
    },
    exclusiveFilter: (frame) => frame.tag === "img" && !allowedImage(frame.attribs.src ?? "", opts.imageOrigins),
    allowedClasses: {},
    nonTextTags: ["style", "script", "textarea", "option", "noscript", "iframe", "object", "embed", "svg", "math", "template"],
  });
}

/** Plain text (for descriptions and feeds). */
export function toPlainText(html: string, max = 300): string {
  const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
