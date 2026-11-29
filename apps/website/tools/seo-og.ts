function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function wrapTitle(title: string, width = 26, maxLines = 3): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of title.split(/\s+/)) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines.slice(0, maxLines);
}

export function markSvg(size: number, background?: string): string {
  const rect = background ? `<rect width="120" height="120" fill="${background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 120 120">${rect}<path d="M60 10 L86 20 V38 C86 54 74 62 60 68 C46 62 34 54 34 38 V20 Z" fill="#121417"/><circle cx="60" cy="36" r="9" fill="#2F6FD8"/><path d="M60 68 V108 M60 90 H72 M60 102 H70" fill="none" stroke="#121417" stroke-width="8" stroke-linecap="round"/></svg>`;
}

export function createOgSvg(title: string, description: string): string {
  const titleLines = wrapTitle(title.replace(/^marquekey\s*[·|-]\s*/i, ""));
  const descriptionLines = wrapTitle(description, 70, 2);
  const titleText = titleLines
    .map(
      (line, index) =>
        `<text x="80" y="${250 + index * 78}" font-size="64" font-weight="700" fill="#121417">${escapeText(line)}</text>`,
    )
    .join("");
  const descriptionText = descriptionLines
    .map(
      (line, index) =>
        `<text x="80" y="${250 + titleLines.length * 78 + 20 + index * 38}" font-size="28" fill="#4a5360">${escapeText(line)}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#f4f6f9"/><rect x="0" y="0" width="12" height="630" fill="#2F6FD8"/><g transform="translate(80 70)">${markSvg(
    72,
  )
    .replace(/^<svg[^>]*>/, "<g>")
    .replace(
      "</svg>",
      "</g>",
    )}</g><text x="170" y="122" font-size="40" font-weight="700" fill="#121417">marquekey</text>${titleText}${descriptionText}</svg>`;
}
