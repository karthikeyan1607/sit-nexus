import { DailyUpdateRecord } from '../types/dailyUpdates';
import {
  buildBackupFilename,
  buildReportFilename,
  isAllProjectsFilter,
  isAllRegionsFilter,
} from './dailyUpdates';

export interface ReportExportMeta {
  date: string;
  regionFilter: string;
  projectFilter: string;
  reportVersion?: number;
  sourceMode?: 'original' | 'enhanced';
  finalizedAt?: string | null;
}

// ============================================================================
// Pure TypeScript OOXML (.docx) Builder (Zero external dependencies)
// Generates a standards-compliant WordprocessingML ZIP package (.docx)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface ZipEntryInput {
  name: string;
  content: string;
}

function createStoredZip(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const checksum = crc32(dataBytes);

    // Local File Header (30 bytes + name)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // compression: STORE
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0, true); // mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central Directory Header (46 bytes + name)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let pos = 0;

  for (const part of localParts) {
    output.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    output.set(part, pos);
    pos += part.length;
  }
  output.set(eocd, pos);

  return output;
}

function buildDocxParagraphXml(
  text: string,
  options: {
    bold?: boolean;
    sizeHalfPoints?: number;
    colorHex?: string;
    spaceBefore?: number;
    spaceAfter?: number;
    bottomBorderColor?: string;
    leftIndent?: number;
  } = {}
): string {
  const {
    bold = false,
    sizeHalfPoints = 21, // 10.5pt
    colorHex = '1F2937',
    spaceBefore = 0,
    spaceAfter = 100,
    bottomBorderColor,
    leftIndent = 0,
  } = options;

  const pBdr = bottomBorderColor
    ? `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${bottomBorderColor}"/></w:pBdr>`
    : '';
  const ind = leftIndent > 0 ? `<w:ind w:left="${leftIndent}"/>` : '';
  const pPr = `<w:pPr>${pBdr}<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}"/>${ind}</w:pPr>`;

  if (!text.trim()) {
    return `<w:p>${pPr}</w:p>`;
  }

  const rPr = `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${
    bold ? '<w:b/>' : ''
  }<w:color w:val="${colorHex}"/><w:sz w:val="${sizeHalfPoints}"/><w:szCs w:val="${sizeHalfPoints}"/></w:rPr>`;

  return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function buildDocxResourceInlineParagraphXml(
  resourceName: string,
  noteText: string
): string {
  const spaceAfter = noteText ? '100' : '30';
  const pPr = `<w:pPr><w:spacing w:before="100" w:after="${spaceAfter}"/><w:ind w:left="120"/></w:pPr>`;
  const boldRPr = `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:color w:val="111827"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>`;
  const bodyRPr = `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:color w:val="1F2937"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>`;
  if (!noteText) {
    return `<w:p>${pPr}<w:r>${boldRPr}<w:t xml:space="preserve">${escapeXml(resourceName + ':')}</w:t></w:r></w:p>`;
  }
  return `<w:p>${pPr}<w:r>${boldRPr}<w:t xml:space="preserve">${escapeXml(resourceName + ':')}</w:t></w:r><w:r>${bodyRPr}<w:t xml:space="preserve">${escapeXml(' ' + noteText)}</w:t></w:r></w:p>`;
}

function parseResourceLine(trimmed: string): { name: string; body: string } | null {
  const match = trimmed.match(/^([A-Za-z][A-Za-z0-9 .,'_-]{1,75}):(?:\s+(.*))?$/);
  if (!match) return null;
  const candidateName = match[1].trim();
  const lower = candidateName.toLowerCase();
  if (
    lower === 'date' ||
    lower === 'region' ||
    lower === 'project' ||
    lower === 'project scope' ||
    lower === 'http' ||
    lower === 'https'
  ) {
    return null;
  }
  return { name: candidateName, body: (match[2] ?? '').trim() };
}

function isStandaloneProjectHeading(
  lines: string[],
  index: number,
  trimmed: string
): boolean {
  if (/^(PROJECT:|Project:|##\s+)/.test(trimmed)) return true;
  if (trimmed.length < 2 || trimmed.length > 75) return false;
  if (/^[-•*]\s+/.test(trimmed)) return false;
  if (/[:.!?]$/.test(trimmed)) return false;
  if (trimmed.includes(': ')) return false;

  const prevTrimmed = index > 0 ? lines[index - 1].trim() : '';
  const prevIsBoundary =
    index === 0 ||
    prevTrimmed === '' ||
    prevTrimmed.startsWith('Date: ') ||
    /^[-=]{10,}$/.test(prevTrimmed);

  // Look ahead to next non-empty line
  let nextNonEmpty = '';
  for (let j = index + 1; j < lines.length; j++) {
    const t = lines[j].trim();
    if (t && !/^[-=]{10,}$/.test(t)) {
      nextNonEmpty = t;
      break;
    }
  }

  return prevIsBoundary && Boolean(parseResourceLine(nextNonEmpty));
}

/**
 * Generates raw bytes of a valid Microsoft Word .docx file preserving
 * project headings, resource names, paragraphs, and line formatting.
 */
export function buildReportDocxBytes(reportContent: string, meta: ReportExportMeta): Uint8Array {
  const regionLabel = isAllRegionsFilter(meta.regionFilter) ? 'All Regions' : meta.regionFilter;
  const projectLabel = isAllProjectsFilter(meta.projectFilter) ? 'All Projects' : meta.projectFilter;

  const paragraphs: string[] = [];

  // Branded Document Header
  paragraphs.push(
    buildDocxParagraphXml('SIT NEXUS — DAILY STANDUP REPORT', {
      bold: true,
      sizeHalfPoints: 32,
      colorHex: '1C1C1C',
      spaceBefore: 0,
      spaceAfter: 80,
      bottomBorderColor: 'FFCC00',
    })
  );

  const metaLine = [
    `Date: ${meta.date}`,
    `Region: ${regionLabel}`,
    `Project Scope: ${projectLabel}`,
    meta.reportVersion ? `Version: v${meta.reportVersion}` : null,
    meta.sourceMode ? `Type: ${meta.sourceMode === 'enhanced' ? 'AI Enhanced' : 'Original'}` : null,
  ]
    .filter(Boolean)
    .join('   |   ');

  paragraphs.push(
    buildDocxParagraphXml(metaLine, {
      bold: false,
      sizeHalfPoints: 18,
      colorHex: '4B5563',
      spaceBefore: 40,
      spaceAfter: 200,
    })
  );

  const rawLines = reportContent.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // Skip duplicate top header/separator lines if already rendered in the styled banner
    if (
      i < 5 &&
      (/^SIT NEXUS\s*[–—-]\s*DAILY STANDUP REPORT/i.test(trimmed) ||
        trimmed.startsWith('Date: ') ||
        /^[-=]{10,}$/.test(trimmed))
    ) {
      continue;
    }

    if (/^[-=]{10,}$/.test(trimmed)) {
      continue;
    }

    if (!trimmed) {
      paragraphs.push(buildDocxParagraphXml('', { spaceBefore: 0, spaceAfter: 60 }));
      continue;
    }

    // Project heading detection: clean project name (or legacy "PROJECT: ..." / "## ...")
    if (isStandaloneProjectHeading(rawLines, i, trimmed)) {
      const cleanHeading = trimmed.replace(/^(PROJECT:|Project:|##\s+)\s*/i, '').trim();
      paragraphs.push(
        buildDocxParagraphXml(cleanHeading, {
          bold: true,
          sizeHalfPoints: 26,
          colorHex: '1C1C1C',
          spaceBefore: 240,
          spaceAfter: 100,
          bottomBorderColor: 'E5E7EB',
        })
      );
      continue;
    }

    // Resource entry detection: "Abhishek A: Currently working..." or "Abhishek A:"
    const parsedResource = parseResourceLine(trimmed.replace(/^###\s+/, ''));
    if (parsedResource) {
      paragraphs.push(
        buildDocxResourceInlineParagraphXml(parsedResource.name, parsedResource.body)
      );
      continue;
    }

    // Regular paragraph / bullet note
    const isBullet = /^[-•*]\s+/.test(trimmed);
    paragraphs.push(
      buildDocxParagraphXml(line, {
        bold: false,
        sizeHalfPoints: 21,
        colorHex: '1F2937',
        spaceBefore: 0,
        spaceAfter: 80,
        leftIndent: isBullet ? 360 : 120,
      })
    );
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
</Relationships>`;

  return createStoredZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'word/_rels/document.xml.rels', content: docRelsXml },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

// ============================================================================
// Pure TypeScript PDF 1.4 Generator (Zero external dependencies, iframe-safe)
// ============================================================================

function sanitizePdfText(str: string): string {
  // PDF standard Helvetica uses WinAnsi/Latin1; replace common Unicode punctuation cleanly
  return String(str)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLine(text: string, maxChars: number): string[] {
  if (!text) return [''];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

export function buildReportPdfBytes(reportContent: string, meta: ReportExportMeta): Uint8Array {
  const regionLabel = isAllRegionsFilter(meta.regionFilter) ? 'All Regions' : meta.regionFilter;
  const projectLabel = isAllProjectsFilter(meta.projectFilter) ? 'All Projects' : meta.projectFilter;

  interface StyledLine {
    text: string;
    bold: boolean;
    size: number;
    spaceBefore: number;
    lineHeight: number;
  }

  const styledLines: StyledLine[] = [
    {
      text: 'SIT NEXUS - DAILY STANDUP REPORT',
      bold: true,
      size: 15,
      spaceBefore: 0,
      lineHeight: 20,
    },
    {
      text: `Date: ${meta.date} | Region: ${regionLabel} | Project Scope: ${projectLabel}`,
      bold: false,
      size: 9.5,
      spaceBefore: 2,
      lineHeight: 16,
    },
    {
      text: '------------------------------------------------------------------------------------',
      bold: false,
      size: 9,
      spaceBefore: 0,
      lineHeight: 14,
    },
  ];

  const rawLines = reportContent.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (
      i < 5 &&
      (/^SIT NEXUS\s*[–—-]\s*DAILY STANDUP REPORT/i.test(trimmed) ||
        trimmed.startsWith('Date: ') ||
        /^[-=]{10,}$/.test(trimmed))
    ) {
      continue;
    }
    if (/^[-=]{10,}$/.test(trimmed)) continue;

    if (!trimmed) {
      styledLines.push({ text: '', bold: false, size: 10, spaceBefore: 0, lineHeight: 8 });
      continue;
    }

    if (isStandaloneProjectHeading(rawLines, i, trimmed)) {
      const heading = trimmed.replace(/^(PROJECT:|Project:|##\s+)\s*/i, '').trim();
      for (const wrapped of wrapTextLine(heading, 75)) {
        styledLines.push({
          text: wrapped,
          bold: true,
          size: 12,
          spaceBefore: 10,
          lineHeight: 16,
        });
      }
      continue;
    }

    const parsedResource = parseResourceLine(trimmed.replace(/^###\s+/, ''));
    if (parsedResource && !parsedResource.body) {
      styledLines.push({
        text: `${parsedResource.name}:`,
        bold: true,
        size: 10.5,
        spaceBefore: 5,
        lineHeight: 14,
      });
      continue;
    }

    for (const wrapped of wrapTextLine(trimmed, 88)) {
      styledLines.push({
        text: wrapped,
        bold: false,
        size: 10,
        spaceBefore: parsedResource && wrapped === wrapTextLine(trimmed, 88)[0] ? 4 : 0,
        lineHeight: 14,
      });
    }
  }

  // Paginate lines across US Letter (612 x 792 pt)
  const pageStreams: string[] = [];
  let currentOps: string[] = [];
  let y = 742;
  const bottomMargin = 54;

  const flushPage = () => {
    if (currentOps.length > 0) {
      pageStreams.push(currentOps.join('\n'));
      currentOps = [];
    }
    y = 742;
  };

  for (const item of styledLines) {
    const needed = item.spaceBefore + item.lineHeight;
    if (y - needed < bottomMargin) {
      flushPage();
    }
    y -= item.spaceBefore;
    if (item.text) {
      const font = item.bold ? '/F2' : '/F1';
      currentOps.push(
        `BT ${font} ${item.size} Tf 50 ${y.toFixed(1)} Td (${sanitizePdfText(item.text)}) Tj ET`
      );
    }
    y -= item.lineHeight;
  }
  flushPage();

  if (pageStreams.length === 0) {
    pageStreams.push('BT /F1 11 Tf 50 740 Td (No report content) Tj ET');
  }

  // Assemble PDF objects:
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold, then pairs of (Page, ContentStream)
  const objects: string[] = [];
  const pageObjNumbers: number[] = [];

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(''); // placeholder for Pages object 2
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  let nextObjNum = 5;
  for (const stream of pageStreams) {
    const pageNum = nextObjNum++;
    const contentNum = nextObjNum++;
    pageObjNumbers.push(pageNum);

    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNumbers
    .map((n) => `${n} 0 R`)
    .join(' ')}] /Count ${pageObjNumbers.length} >>\nendobj\n`;

  const encoder = new TextEncoder();
  const header = '%PDF-1.4\n';
  let body = header;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }

  const xrefStart = body.length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return encoder.encode(body);
}

// ============================================================================
// Browser Download Trigger Helpers
// ============================================================================

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportReportToDocx(reportContent: string, meta: ReportExportMeta): string {
  const bytes = buildReportDocxBytes(reportContent, meta);
  const filename = buildReportFilename(meta.regionFilter, meta.projectFilter, meta.date, 'docx');
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  triggerBlobDownload(blob, filename);
  return filename;
}

export function exportReportToPdf(reportContent: string, meta: ReportExportMeta): string {
  const bytes = buildReportPdfBytes(reportContent, meta);
  const filename = buildReportFilename(meta.regionFilter, meta.projectFilter, meta.date, 'pdf');
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/pdf',
  });
  triggerBlobDownload(blob, filename);
  return filename;
}

// ============================================================================
// Daily Updates Backup Export (JSON & CSV) — Preserves original resource notes
// ============================================================================

export function buildDailyUpdatesBackupJsonString(
  updates: DailyUpdateRecord[],
  scopeDescription = 'All Saved Updates'
): string {
  const payload = {
    schemaVersion: '1.0',
    application: 'SIT Nexus',
    exportType: 'daily_updates_backup',
    exportedAt: new Date().toISOString(),
    scope: scopeDescription,
    recordCount: updates.length,
    storageNotice:
      'Daily Updates are stored locally in browser IndexedDB. Keep exported backups for recovery or sharing across devices.',
    updates: updates.map((u) => ({
      updateId: u.updateId,
      date: u.date,
      resourceId: u.resourceId,
      resourceName: u.resourceName,
      resourceEmail: u.resourceEmail || '',
      region: u.region,
      projectTag: u.projectTag,
      originalNote: u.originalNote,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function exportDailyUpdatesBackupJson(
  updates: DailyUpdateRecord[],
  dateLabel: string,
  scopeDescription?: string
): string {
  const json = buildDailyUpdatesBackupJsonString(updates, scopeDescription);
  const filename = buildBackupFilename(dateLabel, 'json');
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  return filename;
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

export function buildDailyUpdatesBackupCsvString(updates: DailyUpdateRecord[]): string {
  const headers = [
    'Date',
    'Resource ID',
    'Resource Name',
    'Region',
    'Project Tag',
    'Original Note',
    'Created At',
    'Last Updated Timestamp',
  ];

  const rows = updates.map((u) =>
    [
      escapeCsvCell(u.date),
      escapeCsvCell(u.resourceId),
      escapeCsvCell(u.resourceName),
      escapeCsvCell(u.region),
      escapeCsvCell(u.projectTag),
      escapeCsvCell(u.originalNote),
      escapeCsvCell(u.createdAt),
      escapeCsvCell(u.updatedAt),
    ].join(',')
  );

  return [headers.join(','), ...rows].join('\n');
}

export function exportDailyUpdatesBackupCsv(
  updates: DailyUpdateRecord[],
  dateLabel: string
): string {
  const csv = buildDailyUpdatesBackupCsvString(updates);
  const filename = buildBackupFilename(dateLabel, 'csv');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  return filename;
}
