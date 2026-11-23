import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { putVersion } from "./db.ts";
import { ApiError, versionRef } from "./model.ts";
import type { MaterialSection, Ref, Source } from "./model.ts";

export const maxSourceBytes = 12 * 1024 * 1024;
const maxSections = 120;
const maxSourceCharacters = 600_000;

export type Purpose = "textbook" | "assessment" | "supplement";
type MediaType = "text/markdown" | "text/plain" | "application/pdf";

export interface Upload {
  filename: string;
  mediaType: MediaType;
  purpose: Purpose;
  bytes: Buffer;
}

interface StoredFile {
  graph_id: string;
  filename: string;
  media_type: MediaType;
  purpose: Purpose;
  original: Buffer;
  sections: MaterialSection[] | null;
}

export function identifyFile(filename: string, contentType: string, bytes: Buffer): MediaType {
  const extension = filename.toLowerCase().match(/\.[a-z]+$/)?.[0];
  const types: Record<string, MediaType> = {
    ".pdf": "application/pdf", ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain",
  };
  const mediaType = extension && types[extension];
  const mime = contentType.toLowerCase().split(";")[0];
  const isPdf = bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  if (!mediaType || !bytes.length || bytes.length > maxSourceBytes ||
    ((mediaType === "application/pdf") !== isPdf) ||
    (mime !== mediaType && mime !== "application/octet-stream" &&
      !(mediaType === "text/markdown" && mime === "text/plain"))) {
    throw new ApiError(422, "INVALID_INPUT", "请上传有效的 PDF、Markdown 或 UTF-8 文本文件");
  }
  return mediaType;
}

export async function storeMaterial(client: PoolClient, learner: string, graphId: string, upload: Upload) {
  const graph = await client.query("SELECT 1 FROM graphs WHERE learner_id = $1 AND id = $2", [learner, graphId]);
  if (!graph.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const source: Source = {
    id: randomUUID(),
    revision: 1,
    title: upload.filename,
    media_type: upload.mediaType,
  };
  await putVersion(client, learner, graphId, "source", source);
  await client.query(
    `INSERT INTO source_files (learner_id, graph_id, id, revision, filename, media_type, purpose, original)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [learner, graphId, source.id, source.revision, upload.filename, upload.mediaType, upload.purpose, upload.bytes],
  );
  return { source_ref: versionRef("source", source), parse_status: "queued" };
}

export async function sourceFile(
  client: Pool | PoolClient, learner: string, id: string, revision: number,
): Promise<StoredFile> {
  const { rows } = await client.query<StoredFile>(
    `SELECT graph_id, filename, media_type, purpose, original, sections FROM source_files
     WHERE learner_id = $1 AND id = $2 AND revision = $3`,
    [learner, id, revision],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该版本的上传原件");
  return rows[0];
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
    // Preserve a meaningful preamble in the first section's text and source range.
    const preamble = i === 0 ? lines.slice(firstIsTitle ? headings[0].index + 1 : 0, index).join("\n").trim() : "";
    return {
      section_id: sectionId, title: sectionId,
      text_md: [preamble, content].filter(Boolean).join("\n\n"),
      line_start: i === 0 && preamble ? 1 : index + 1, line_end: end,
      ...(content ? {} : { issue: "EMPTY_SECTION" }),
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

export async function extractMaterial(pool: Pool, learner: string, ref: Ref, file: StoredFile): Promise<MaterialSection[]> {
  if (file.sections !== null) return file.sections;
  let sections: MaterialSection[];
  try {
    if (file.media_type === "application/pdf") {
      sections = await pdfSections(file.original);
    } else {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file.original);
      if (text.includes("\0")) throw new Error("Material contains binary data");
      if (text.length > maxSourceCharacters) throw new ApiError(422, "MATERIAL_TOO_LARGE", "教材文字超过当前批次上限");
      sections = textSections(text, file.media_type === "text/markdown");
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
