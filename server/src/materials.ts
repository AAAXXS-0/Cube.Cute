import { createHash, randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import type { Pool, PoolClient } from "pg";
import { putVersion } from "./db.ts";
import { ApiError, versionRef } from "./model.ts";
import type { MaterialSection, Ref, Source } from "./model.ts";
import { enqueueOperation } from "./operations.ts";

export const maxSourceBytes = 12 * 1024 * 1024;
const maxSections = 240;
const maxSourceCharacters = 600_000;

export type Purpose = "textbook" | "assessment" | "supplement" | "records";
export type SourceKind = "file" | "url" | "raw_text" | "chat_log";
export type MediaType =
  | "text/markdown"
  | "text/plain"
  | "text/html"
  | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/epub+zip";

export interface Upload {
  filename: string;
  mediaType: MediaType;
  purpose: Purpose;
  bytes: Buffer;
}

export interface SourceInput {
  kind: Exclude<SourceKind, "file">;
  purpose?: Purpose;
  url?: string;
  title?: string;
  body_md?: string;
}

export interface StoredFile {
  graph_id: string;
  filename: string;
  media_type: MediaType;
  purpose: Purpose;
  source_kind: SourceKind;
  sha256: string | null;
  source_url: string | null;
  accessed_at: Date | null;
  original: Buffer;
  sections: MaterialSection[] | null;
}

function extension(filename: string): string | undefined {
  return filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
}

function isZip(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b &&
    bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function identifyFile(filename: string, contentType: string, bytes: Buffer): MediaType {
  const types: Record<string, MediaType> = {
    ".pdf": "application/pdf",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".epub": "application/epub+zip",
  };
  const mediaType = types[extension(filename) ?? ""];
  const mime = contentType.toLowerCase().split(";")[0];
  const validSignature = mediaType === "application/pdf"
    ? bytes.subarray(0, 5).toString("ascii") === "%PDF-"
    : mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        mediaType === "application/epub+zip"
      ? isZip(bytes)
      : true;
  if (!mediaType || !bytes.length || bytes.length > maxSourceBytes || !validSignature ||
    (mime !== mediaType && mime !== "application/octet-stream" &&
      !(mediaType === "text/markdown" && mime === "text/plain"))) {
    throw new ApiError(422, "INVALID_INPUT", "请上传有效的 PDF、Word、EPUB、Markdown 或 UTF-8 文本文件");
  }
  return mediaType;
}

function parseStatus(sections: MaterialSection[] | null): "queued" | "succeeded" | "needs_source" {
  if (sections === null) return "queued";
  return sections.some((section) => section.issue) ? "needs_source" : "succeeded";
}

async function existingSource(
  client: PoolClient, learner: string, graphId: string, sha256: string,
) {
  const { rows } = await client.query<{
    id: string; revision: number; sections: MaterialSection[] | null; purpose: Purpose;
  }>(
    `SELECT id, revision, sections, purpose FROM source_files
     WHERE learner_id = $1 AND graph_id = $2 AND sha256 = $3 ORDER BY revision DESC LIMIT 1`,
    [learner, graphId, sha256],
  );
  const row = rows[0];
  return row
    ? { source_ref: { kind: "source" as const, id: row.id, revision: row.revision },
      parse_status: parseStatus(row.sections), purpose: row.purpose, duplicate: true }
    : undefined;
}

async function insertSource(
  client: PoolClient,
  learner: string,
  graphId: string,
  value: {
    filename: string;
    title: string;
    mediaType: MediaType;
    purpose: Purpose;
    sourceKind: SourceKind;
    bytes: Buffer;
    sha256: string;
    url?: string;
    accessedAt?: Date;
  },
) {
  const graph = await client.query("SELECT 1 FROM graphs WHERE learner_id = $1 AND id = $2", [learner, graphId]);
  if (!graph.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const source: Source = {
    id: randomUUID(),
    revision: 1,
    title: value.title,
    media_type: value.mediaType,
    source_kind: value.sourceKind,
    ...(value.url ? { url: value.url } : {}),
    ...(value.accessedAt ? { accessed_at: value.accessedAt.toISOString() } : {}),
  };
  await putVersion(client, learner, graphId, "source", source);
  await client.query(
    `INSERT INTO source_files (
       learner_id, graph_id, id, revision, filename, media_type, purpose, original,
       source_kind, sha256, source_url, accessed_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [learner, graphId, source.id, source.revision, value.filename, value.mediaType, value.purpose,
      value.bytes, value.sourceKind, value.sha256, value.url ?? null, value.accessedAt ?? null],
  );
  return { source_ref: versionRef("source", source), parse_status: "queued" as const,
    purpose: value.purpose, duplicate: false };
}

async function enqueueNormalization(
  client: PoolClient, learner: string, graphId: string, sourceRef: Ref, purpose: Purpose,
): Promise<string> {
  return await enqueueOperation(client, learner, graphId, null, {
    role: "keeper",
    operation: "normalize_records",
    source_refs: [sourceRef],
    allowed_refs: [sourceRef],
    request: { source_refs: [sourceRef], intent: purpose === "records" ? "records" : "supplement" },
  });
}

export async function storeMaterial(client: PoolClient, learner: string, graphId: string, upload: Upload) {
  const sha256 = createHash("sha256").update(upload.bytes).digest("hex");
  const duplicate = await existingSource(client, learner, graphId, sha256);
  if (duplicate) return duplicate;
  const stored = await insertSource(client, learner, graphId, {
    filename: upload.filename, title: upload.filename, mediaType: upload.mediaType,
    purpose: upload.purpose, sourceKind: "file", bytes: upload.bytes, sha256,
  });
  if (upload.purpose !== "supplement" && upload.purpose !== "records") return stored;
  return { ...stored, job_id: await enqueueNormalization(client, learner, graphId, stored.source_ref, upload.purpose) };
}

export async function storeSourceInput(
  client: PoolClient, learner: string, graphId: string, input: SourceInput, bytes: Buffer,
) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const duplicate = await existingSource(client, learner, graphId, sha256);
  if (duplicate) return duplicate;
  const purpose = input.purpose ?? "supplement";
  const accessedAt = input.kind === "url" ? new Date() : undefined;
  const title = input.title?.trim() || (input.kind === "url" ? input.url ?? "网页资料" : "文本资料");
  const stored = await insertSource(client, learner, graphId, {
    filename: title, title, mediaType: input.kind === "url" ? "text/html" : "text/markdown",
    purpose, sourceKind: input.kind, bytes, sha256, url: input.url, accessedAt,
  });
  if (purpose !== "supplement" && purpose !== "records") return stored;
  return { ...stored, job_id: await enqueueNormalization(client, learner, graphId, stored.source_ref, purpose) };
}

export async function fetchUrlSource(input: SourceInput): Promise<{ bytes: Buffer; accessedAt: Date }> {
  let url: URL;
  try {
    url = new URL(input.url ?? "");
  } catch {
    throw new ApiError(422, "INVALID_INPUT", "网页资料需要有效的 URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new ApiError(422, "INVALID_INPUT", "网页资料只支持 HTTP(S) URL");
  }
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
      headers: { "user-agent": "Cube.Cute source importer" },
    });
  } catch (error) {
    throw new ApiError(422, "SOURCE_UNAVAILABLE", "网页资料暂时无法读取",
      { cause: error instanceof Error ? error.message : "unknown" });
  }
  if (!response.ok) throw new ApiError(422, "SOURCE_UNAVAILABLE", `网页资料返回 HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !/(text\/html|application\/xhtml\+xml|text\/plain)/i.test(contentType)) {
    throw new ApiError(422, "INVALID_INPUT", "网页资料不是可提取正文的 HTML 或文本");
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxSourceBytes) {
    throw new ApiError(422, "MATERIAL_TOO_LARGE", "网页资料大小超出当前批次上限");
  }
  return { bytes, accessedAt: new Date() };
}

export async function sourceFile(
  client: Pool | PoolClient, learner: string, id: string, revision: number,
): Promise<StoredFile> {
  const { rows } = await client.query<StoredFile>(
    `SELECT graph_id, filename, media_type, purpose, source_kind, sha256, source_url, accessed_at, original, sections
     FROM source_files WHERE learner_id = $1 AND id = $2 AND revision = $3`,
    [learner, id, revision],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该版本的上传原件");
  return rows[0];
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

export function htmlToMarkdown(html: string): string {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, text: string) =>
      `\n\n${"#".repeat(Number(level))} ${text.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|section|article|li|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const text = decodeEntities(body).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return title ? `# ${decodeEntities(title.replace(/<[^>]+>/g, "").trim())}\n\n${text}` : text;
}

export function textSections(text: string, isMarkdown: boolean): MaterialSection[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const headings: { index: number; level: number; title: string }[] = [];
  let fence: string | undefined;
  if (isMarkdown) {
    for (const [index, line] of lines.entries()) {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (fence[0] === marker[0] && marker.length >= fence.length &&
          /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line)) fence = undefined;
        continue;
      }
      if (fence) continue;
      const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
      const title = heading?.[2].replace(/[ \t]+#+[ \t]*$/, "").trim().normalize("NFC");
      if (heading && title) headings.push({ index, level: heading[1].length, title });
    }
  }

  if (headings.length <= 1) {
    const headingIndex = headings[0]?.index;
    const content = lines.filter((_, index) => index !== headingIndex).join("\n").trim();
    const title = headings[0]?.title || "全文";
    return [{
      section_id: title, title, text_md: content,
      line_start: 1, line_end: lines.length,
      ...(content ? {} : { issue: "EMPTY_SECTION" }),
    }];
  }
  const firstIsTitle = headings[0].level === 1 && headings.slice(1).every(({ level }) => level > 1);
  const sections = firstIsTitle ? headings.slice(1) : headings;
  const usedTitles = new Set<string>();
  return sections.map(({ index, title }, i) => {
    const end = sections[i + 1]?.index ?? lines.length;
    const content = lines.slice(index + 1, end).join("\n").trim();
    let sectionId = title;
    for (let suffix = 2; usedTitles.has(sectionId); suffix++) sectionId = `${title} (${suffix})`;
    usedTitles.add(sectionId);
    const preamble = i === 0 ? lines.slice(firstIsTitle ? headings[0].index + 1 : 0, index).join("\n").trim() : "";
    return {
      section_id: sectionId, title: sectionId,
      text_md: [preamble, content].filter(Boolean).join("\n\n"),
      line_start: i === 0 && preamble ? 1 : index + 1, line_end: end,
      ...(content ? {} : { issue: "EMPTY_SECTION" }),
    };
  });
}

export function chatSections(text: string): MaterialSection[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const starts: { index: number; speaker: string }[] = [];
  for (const [index, line] of lines.entries()) {
    const match = line.match(/^\s*([^:：\n]{1,40})[:：]\s*(.*)$/);
    if (match) starts.push({ index, speaker: match[1].trim() });
  }
  if (starts.length < 2) return textSections(text, false);
  return starts.map(({ index, speaker }, position) => {
    const end = starts[position + 1]?.index ?? lines.length;
    return {
      section_id: `对话 ${position + 1} · ${speaker}`,
      title: `对话 ${position + 1} · ${speaker}`,
      text_md: lines.slice(index, end).join("\n").trim(),
      line_start: index + 1,
      line_end: end,
    };
  });
}

export async function pdfSections(bytes: Buffer): Promise<MaterialSection[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true, useSystemFonts: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > maxSections) {
      throw new ApiError(422, "MATERIAL_TOO_LARGE", `当前批次的 PDF 最多支持 ${maxSections} 页`);
    }
    const labels = await doc.getPageLabels();
    const sections: MaterialSection[] = [];
    let size = 0;
    for (let page = 1; page <= doc.numPages; page++) {
      const pdf = await doc.getPage(page);
      const content = await pdf.getTextContent();
      const text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      size += text.length;
      if (size > maxSourceCharacters) throw new ApiError(422, "MATERIAL_TOO_LARGE", "提取的教材文字超过当前批次上限");
      sections.push({
        section_id: `page:${page}`, title: `第 ${page} 页`, text_md: text,
        page, ...(labels?.[page - 1] ? { label: labels[page - 1] } : {}),
        ...(text ? {} : { issue: "NO_TEXT_LAYER" }),
      });
      pdf.cleanup();
    }
    return sections;
  } finally {
    await task.destroy().catch(() => {});
  }
}

function selectedZipEntries(bytes: Buffer, wanted: (name: string) => boolean) {
  const entries = unzipSync(new Uint8Array(bytes), {
    filter: (file) => wanted(file.name) && file.originalSize <= maxSourceBytes,
  });
  let total = 0;
  for (const value of Object.values(entries)) {
    total += value.byteLength;
    if (total > maxSourceBytes * 2) throw new ApiError(422, "MATERIAL_TOO_LARGE", "压缩资料解压后超过当前批次上限");
  }
  return entries;
}

function docxText(xml: string): string {
  const paragraphs = xml.match(/<w:p[\s\S]*?<\/w:p>/g) ?? [];
  return paragraphs.map((paragraph) => {
    const style = paragraph.match(/<w:pStyle[^>]*w:val="([^"]+)"/i)?.[1] ?? "";
    const text = decodeEntities([...paragraph.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)]
      .map((match) => match[1]).join("")).trim();
    if (!text) return "";
    const heading = style.match(/Heading\s*([1-6])/i)?.[1];
    return heading ? `${"#".repeat(Number(heading))} ${text}` : text;
  }).filter(Boolean).join("\n\n");
}

function epubSections(bytes: Buffer): MaterialSection[] {
  const archive = selectedZipEntries(bytes, (name) =>
    name === "META-INF/container.xml" || name.endsWith(".opf") || /\.(xhtml|html|htm)$/i.test(name));
  const read = (name: string) => archive[name] ? strFromU8(archive[name]) : undefined;
  const container = read("META-INF/container.xml");
  const opfPath = container?.match(/full-path="([^"]+)"/i)?.[1];
  const opf = opfPath ? read(opfPath) : undefined;
  if (!opf || !opfPath) throw new Error("EPUB package is missing its OPF document");
  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map<string, string>();
  for (const match of opf.matchAll(/<item\b([^>]*)>/gi)) {
    const id = match[1].match(/\bid="([^"]+)"/i)?.[1];
    const href = match[1].match(/\bhref="([^"]+)"/i)?.[1];
    if (id && href) manifest.set(id, decodeURIComponent(href));
  }
  const order = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/gi)].map((match) => match[1]);
  const names = order.map((id) => base + manifest.get(id)).filter((name): name is string => Boolean(name));
  const sections: MaterialSection[] = [];
  let size = 0;
  for (const [index, name] of names.entries()) {
    const html = read(name);
    if (!html) continue;
    const text = htmlToMarkdown(html);
    size += text.length;
    if (size > maxSourceCharacters) throw new ApiError(422, "MATERIAL_TOO_LARGE", "提取的教材文字超过当前批次上限");
    const heading = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const title = heading ? decodeEntities(heading.replace(/<[^>]+>/g, "").trim()) :
      text.match(/^#\s+(.+)$/m)?.[1]?.trim() || `章节 ${index + 1}`;
    sections.push({
      section_id: title, title, text_md: text,
      ...(text ? {} : { issue: "EMPTY_SECTION" }),
    });
  }
  return sections;
}

export async function extractMaterial(pool: Pool, learner: string, ref: Ref, file: StoredFile): Promise<MaterialSection[]> {
  if (file.sections !== null) return file.sections;
  let sections: MaterialSection[];
  try {
    if (file.media_type === "application/pdf") {
      sections = await pdfSections(file.original);
    } else if (file.media_type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      const archive = selectedZipEntries(file.original, (name) => name === "word/document.xml");
      const xml = archive["word/document.xml"];
      if (!xml) throw new Error("DOCX document body is missing");
      sections = textSections(docxText(strFromU8(xml)), true);
    } else if (file.media_type === "application/epub+zip") {
      sections = epubSections(file.original);
    } else {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file.original);
      if (text.includes("\0")) throw new Error("Material contains binary data");
      if (text.length > maxSourceCharacters) throw new ApiError(422, "MATERIAL_TOO_LARGE", "教材文字超过当前批次上限");
      sections = file.media_type === "text/html"
        ? textSections(htmlToMarkdown(text), true)
        : file.source_kind === "chat_log" ? chatSections(text) : textSections(text, file.media_type === "text/markdown");
    }
    if (sections.length > maxSections) throw new ApiError(422, "MATERIAL_TOO_LARGE", "教材小节数超过当前批次上限");
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // An unreadable original stays downloadable and becomes an explicit missing-material issue.
    sections = [{ section_id: "全文", title: "全文", text_md: "", issue: "UNREADABLE_SOURCE" }];
  }
  await pool.query(
    `UPDATE source_files SET sections = $4
     WHERE learner_id = $1 AND id = $2 AND revision = $3 AND sections IS NULL`,
    [learner, ref.id, ref.revision, JSON.stringify(sections)],
  );
  return sections;
}
