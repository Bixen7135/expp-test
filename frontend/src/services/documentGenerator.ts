// src/services/documentGenerator.ts

// ---------- PDF (Ð‘Ð ÐÐ£Ð—Ð•Ð ) ----------
import { jsPDF } from 'jspdf';
import katex from 'katex';
import { toPng } from 'html-to-image';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';

// Ð¢Ð²Ð¾Ð¹ Ñ‚Ð¸Ð¿ Ð·Ð°Ð´Ð°Ñ‡Ð¸
import type { Question } from '../types/exam';

export interface DocumentOptions {
  includeSolutions: boolean;
  includeAnswers: boolean;
  includeAnswerSpaces?: boolean;
}

type Token =
  | { type: 'text'; text: string }
  | { type: 'image'; dataUrl: string; display: boolean };

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

// ---------- Ð£Ð¢Ð˜Ð›Ð˜Ð¢Ð« ----------

/** ÐÐ¾Ñ€Ð¼Ð°Ð»Ð¸Ð·ÑƒÐµÐ¼ \(...\), \[...\], $$..$$ Ð² Ð²Ð¸Ð´, ÐºÐ¾Ñ‚Ð¾Ñ€Ñ‹Ð¹ ÑÑ‚Ð°Ð±Ð¸Ð»ÑŒÐ½Ð¾ ÐµÑÑ‚ Pandoc */
const normalizeMathForPandoc = (s: string) =>
  s
    .replace(/\\\(([\s\S]*?)\\\)/g, '$$$1$$') // \(..\) -> $..$
    .replace(/\\\[([\s\S]*?)\\\]/g, '$$$$\n$1\n$$$$'); // \[..\] -> $$..$$

/** KaTeX (HTML) â†’ PNG dataURL (Ð´Ð»Ñ jsPDF). Ð¢Ð¾Ð»ÑŒÐºÐ¾ Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ðµ. */
async function renderLatexToPngDataUrl(latex: string, displayMode = false): Promise<string> {
  if (!isBrowser) {
    throw new Error('renderLatexToPngDataUrl Ð´Ð¾Ð»Ð¶ÐµÐ½ Ð²Ñ‹Ð·Ñ‹Ð²Ð°Ñ‚ÑŒÑÑ Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ðµ');
  }

  const html = katex.renderToString(latex, {
    output: 'html', // Ð´Ð¾Ð¿ÑƒÑÑ‚Ð¸Ð¼Ñ‹Ðµ Ð·Ð½Ð°Ñ‡ÐµÐ½Ð¸Ñ Ñ‚Ð¸Ð¿Ð¾Ð² Ñƒ KaTeX: 'html' | 'mathml' | 'htmlAndMathml'
    displayMode,
    throwOnError: false,
    strict: 'warn',
    trust: true,
  });

  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-100000px';
  container.style.top = '-100000px';
  container.style.backgroundColor = '#ffffff';
  container.innerHTML = html;
  document.body.appendChild(container);

  try {
    const dataUrl = await toPng(container, {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      cacheBust: true,
    });
    return dataUrl;
  } finally {
    document.body.removeChild(container);
  }
}

/** Ð Ð°Ð·Ð±Ð¸Ð²Ð°ÐµÐ¼ Ñ‚ÐµÐºÑÑ‚ Ð½Ð° Ð¿Ð¾ÑÐ»ÐµÐ´Ð¾Ð²Ð°Ñ‚ÐµÐ»ÑŒÐ½Ð¾ÑÑ‚ÑŒ Ñ‚Ð¾ÐºÐµÐ½Ð¾Ð²: Ð¾Ð±Ñ‹Ñ‡Ð½Ñ‹Ð¹ Ñ‚ÐµÐºÑÑ‚ Ð¸ PNG-Ñ„Ð¾Ñ€Ð¼ÑƒÐ»Ñ‹ */
async function tokenizeRichMath(text: string): Promise<Token[]> {
  if (!isBrowser) {
    // Ð’ ÑÐµÑ€Ð²ÐµÑ€Ð½Ð¾Ð¼ Ð¾ÐºÑ€ÑƒÐ¶ÐµÐ½Ð¸Ð¸ Ð²ÐµÑ€Ð½Ñ‘Ð¼ Ð¿Ñ€Ð¾ÑÑ‚Ð¾ Ñ‚ÐµÐºÑÑ‚ (PDF Ð½Ðµ Ð³ÐµÐ½ÐµÑ€Ð¸Ð¼ Ð½Ð° ÑÐµÑ€Ð²ÐµÑ€Ðµ)
    return [{ type: 'text', text }];
  }

  // ÐŸÐ¾Ð´Ð´ÐµÑ€Ð¶Ð¸Ð¼ $$..$$ ÐºÐ°Ðº ÑÐºÐ²Ð¸Ð²Ð°Ð»ÐµÐ½Ñ‚ \[..\]
  let src = text.replace(/\$\$([\s\S]*?)\$\$/g, '\\[$1\\]');

  const blockRe = /\\\[([\s\S]*?)\\\]/g; // \[ .. \]
  const inlineRe = /\\\(([\s\S]*?)\\\)/g; // \( .. \)

  const out: Token[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;

  // Ð¡Ð½Ð°Ñ‡Ð°Ð»Ð° Ð²Ñ‹Ñ€ÐµÐ·Ð°ÐµÐ¼ Ð±Ð»Ð¾ÐºÐ¸ \[...\]
  while ((m = blockRe.exec(src)) !== null) {
    const [full, body] = m;
    const start = m.index;
    if (start > cursor) {
      await pushInline(src.slice(cursor, start), out);
    }
    const dataUrl = await renderLatexToPngDataUrl(body, true);
    out.push({ type: 'image', dataUrl, display: true });
    cursor = start + full.length;
  }
  if (cursor < src.length) {
    await pushInline(src.slice(cursor), out);
  }

  return out;

  async function pushInline(segment: string, acc: Token[]) {
    let c = 0, mm: RegExpExecArray | null;
    while ((mm = inlineRe.exec(segment)) !== null) {
      const [fu, body] = mm;
      const st = mm.index;
      if (st > c) acc.push({ type: 'text', text: segment.slice(c, st) });
      const dataUrl = await renderLatexToPngDataUrl(body, false);
      acc.push({ type: 'image', dataUrl, display: false });
      c = st + fu.length;
    }
    if (c < segment.length) acc.push({ type: 'text', text: segment.slice(c) });
  }
}

// ÐŸÑ€Ð¾ÑÑ‚Ñ‹Ðµ Ð½Ð°ÑÑ‚Ñ€Ð¾Ð¹ÐºÐ¸ Ð¼ÐµÑÑ‚Ð° Ð´Ð»Ñ Ð¾Ñ‚Ð²ÐµÑ‚Ð¾Ð² (ÐºÐ°Ðº Ñƒ Ñ‚ÐµÐ±Ñ)
const taskTypeConfigs: Record<
  string,
  { answerSpacing: number; includeAnswerBox: boolean; answerFormat?: string }
> = {
  Essay: { answerSpacing: 100, includeAnswerBox: true, answerFormat: 'Write your essay here (minimum 300 words):' },
  'Short Answer': { answerSpacing: 40, includeAnswerBox: true, answerFormat: 'Answer:' },
  'Problem Solving': { answerSpacing: 60, includeAnswerBox: true, answerFormat: 'Show your work:' },
  Coding: { answerSpacing: 80, includeAnswerBox: true, answerFormat: 'Write your code here:' },
  'Case Study': { answerSpacing: 80, includeAnswerBox: true, answerFormat: 'Analysis:' },
  'Data Analysis': { answerSpacing: 60, includeAnswerBox: true, answerFormat: 'Analysis and Findings:' },
  'Multiple Choice': { answerSpacing: 10, includeAnswerBox: false },
  'True/False': { answerSpacing: 10, includeAnswerBox: false },
  'Fill in the Blank': { answerSpacing: 20, includeAnswerBox: true },
  Matching: { answerSpacing: 30, includeAnswerBox: true },
};

// ---------- PDF: Ð“Ð•ÐÐ•Ð ÐÐ¦Ð˜Ð¯ (Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€, jsPDF + KaTeX PNG) ----------
export async function generatePDF(
  tasks: Question[],
  options: DocumentOptions,
  title: string = 'Task Sheet'
): Promise<Blob> {
  if (!isBrowser) {
    throw new Error('generatePDF Ñ€Ð°ÑÑÑ‡Ð¸Ñ‚Ð°Ð½ Ð½Ð° Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€ (Ð¸ÑÐ¿Ð¾Ð»ÑŒÐ·ÑƒÐµÑ‚ canvas/html-to-image).');
  }

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = 48;
  const margin = 48;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const maxWidth = pageWidth - margin * 2;

  const ensureSpace = (need: number) => {
    if (y + need > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
  };

  // Ð—Ð°Ð³Ð¾Ð»Ð¾Ð²Ð¾Ðº
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(title, pageWidth / 2, y, { align: 'center' });
  y += 28;

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const cfg = taskTypeConfigs[t.type] ?? { answerSpacing: 20, includeAnswerBox: false };

    // Ð¢ÐµÐºÑÑ‚ Ð·Ð°Ð´Ð°Ð½Ð¸Ñ + Ñ„Ð¾Ñ€Ð¼ÑƒÐ»Ñ‹
    const linePrefix = `${i + 1}. `;
    const tokens = await tokenizeRichMath(linePrefix + (t.text ?? ''));

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);

    let x = margin;
    for (const token of tokens) {
      if (token.type === 'text') {
        const lines = doc.splitTextToSize(token.text, maxWidth - (x - margin));
        for (const ln of lines) {
          ensureSpace(16);
          doc.text(ln, x, y);
          y += 16;
          x = margin;
        }
      } else {
        // ÐºÐ°Ñ€Ñ‚Ð¸Ð½ÐºÐ° Ñ Ñ„Ð¾Ñ€Ð¼ÑƒÐ»Ð¾Ð¹
        // @ts-ignore â€” Ñ‚Ð¸Ð¿ Ñƒ jsPDF Ð½Ðµ Ð²ÑÐµÐ³Ð´Ð° ÑÐ¾Ð´ÐµÑ€Ð¶Ð¸Ñ‚ getImageProperties
        const imgProps = (doc as any).getImageProperties(token.dataUrl);
        const scale = Math.min(1, maxWidth / imgProps.width);
        const w = imgProps.width * scale;
        const h = imgProps.height * scale;
        ensureSpace(h + 6);
        doc.addImage(token.dataUrl, 'PNG', margin, y, w, h);
        y += h + 6;
        x = margin;
      }
    }


    // ÐœÐµÑÑ‚Ð° Ð´Ð»Ñ Ð¾Ñ‚Ð²ÐµÑ‚Ð¾Ð² (ÑÐ¾Ñ…Ñ€Ð°Ð½ÐµÐ½Ð° Ñ‚Ð²Ð¾Ñ Ð»Ð¾Ð³Ð¸ÐºÐ° Ð² ÑƒÐ¿Ñ€Ð¾Ñ‰Ñ‘Ð½Ð½Ð¾Ð¼ Ð²Ð¸Ð´Ðµ)
    if (options.includeAnswerSpaces && t.type.toLowerCase() !== 'multiple choice') {
      ensureSpace(10);
      if (cfg.answerFormat) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(10);
        const lines = doc.splitTextToSize(cfg.answerFormat, maxWidth);
        for (const ln of lines) {
          ensureSpace(12);
          doc.text(ln, margin, y);
          y += 12;
        }
      }

      doc.setDrawColor(120);
      doc.setLineWidth(0.7);

      switch (t.type.toLowerCase()) {
        case 'true-false': {
          ensureSpace(24);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(11);
          doc.rect(margin, y - 10, 12, 12);
          doc.text('True', margin + 20, y);
          doc.rect(margin + 80, y - 10, 12, 12);
          doc.text('False', margin + 100, y);
          y += 26;
          break;
        }
        case 'essay': {
          const h = 150;
          ensureSpace(h + 10);
          doc.rect(margin, y, maxWidth, h);
          y += h + 12;
          break;
        }
        case 'calculation': {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(10);
          ensureSpace(12);
          doc.text('Work space:', margin, y);
          y += 12;

          const h = 100;
          ensureSpace(h + 14);
          doc.rect(margin, y, maxWidth, h);
          y += h + 14;

          doc.setFont('helvetica', 'normal');
          ensureSpace(14);
          doc.text('Final answer:', margin, y);
          doc.line(margin + 60, y, margin + maxWidth, y);
          y += 22;
          break;
        }
        case 'matching': {
          ensureSpace(24);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(10);
          for (let k = 0; k < 4; k++) {
            const bx = margin + k * (maxWidth / 4);
            doc.text(`${k + 1}.`, bx, y);
            doc.rect(bx + 14, y - 10, 28, 14);
          }
          y += 24;
          break;
        }
        default: {
          if (cfg.answerSpacing >= 60) {
            ensureSpace(cfg.answerSpacing + 10);
            doc.rect(margin, y, maxWidth, cfg.answerSpacing);
            y += cfg.answerSpacing + 12;
          } else {
            ensureSpace(50);
            doc.text('Answer:', margin, y);
            doc.line(margin + 42, y, margin + maxWidth, y);
            doc.line(margin, y + 16, margin + maxWidth, y + 16);
            doc.line(margin, y + 32, margin + maxWidth, y + 32);
            y += 50;
          }
          break;
        }
      }
    }

    y += 10;
  }

  // Ð Ð°Ð·Ð´ÐµÐ» Ñ€ÐµÑˆÐµÐ½Ð¸Ð¹/Ð¾Ñ‚Ð²ÐµÑ‚Ð¾Ð²
  if (options.includeSolutions || options.includeAnswers) {
    doc.addPage();
    y = margin;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('Solutions and Answers', pageWidth / 2, y, { align: 'center' });
    y += 20;

    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      ensureSpace(16);
      doc.text(`Task ${i + 1}:`, margin, y);
      y += 14;

      // ÐšÑ€Ð°Ñ‚ÐºÐ¸Ð¹ Ñ‚ÐµÐºÑÑ‚
      if (t.text) {
        const preview = t.text.length > 180 ? t.text.slice(0, 180) + 'â€¦' : t.text;
        const toks = await tokenizeRichMath(preview);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        for (const tok of toks) {
          if (tok.type === 'text') {
            const lines = doc.splitTextToSize(tok.text, maxWidth);
            for (const ln of lines) {
              ensureSpace(12);
              doc.text(ln, margin, y);
              y += 12;
            }
          } else {
            // @ts-ignore
            const imgProps = (doc as any).getImageProperties(tok.dataUrl);
            const scale = Math.min(1, maxWidth / imgProps.width);
            const w = imgProps.width * scale;
            const h = imgProps.height * scale;
            ensureSpace(h + 6);
            doc.addImage(tok.dataUrl, 'PNG', margin, y, w, h);
            y += h + 6;
          }
        }
      }

      if (options.includeSolutions && t.solution) {
        ensureSpace(14);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Solution:', margin, y);
        y += 12;

        const toks = await tokenizeRichMath(t.solution);
        doc.setFont('helvetica', 'normal');
        for (const tok of toks) {
          if (tok.type === 'text') {
            const lines = doc.splitTextToSize(tok.text, maxWidth);
            for (const ln of lines) {
              ensureSpace(12);
              doc.text(ln, margin, y);
              y += 12;
            }
          } else {
            // @ts-ignore
            const imgProps = (doc as any).getImageProperties(tok.dataUrl);
            const scale = Math.min(1, maxWidth / imgProps.width);
            const w = imgProps.width * scale;
            const h = imgProps.height * scale;
            ensureSpace(h + 6);
            doc.addImage(tok.dataUrl, 'PNG', margin, y, w, h);
            y += h + 6;
          }
        }
      }

      if (options.includeAnswers && t.answer) {
        ensureSpace(14);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Answer:', margin, y);
        y += 12;

        const toks = await tokenizeRichMath(t.answer);
        doc.setFont('helvetica', 'normal');
        for (const tok of toks) {
          if (tok.type === 'text') {
            const lines = doc.splitTextToSize(tok.text, maxWidth);
            for (const ln of lines) {
              ensureSpace(12);
              doc.text(ln, margin, y);
              y += 12;
            }
          } else {
            // @ts-ignore
            const imgProps = (doc as any).getImageProperties(tok.dataUrl);
            const scale = Math.min(1, maxWidth / imgProps.width);
            const w = imgProps.width * scale;
            const h = imgProps.height * scale;
            ensureSpace(h + 6);
            doc.addImage(tok.dataUrl, 'PNG', margin, y, w, h);
            y += h + 6;
          }
        }
      }

      y += 10;
    }
  }

  return doc.output('blob');
}

// ---------- DOCX (Ð¡Ð•Ð Ð’Ð•Ð /Node) / Ð¸Ð»Ð¸ Ð·Ð°Ð¿Ñ€Ð¾Ñ Ðº ÑÐµÑ€Ð²ÐµÑ€Ñƒ Ð¸Ð· Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ð° ----------

/** Ð¡Ð±Ð¾Ñ€ÐºÐ° Markdown Ð¸Ð· Ð¼Ð°ÑÑÐ¸Ð²Ð° Ð·Ð°Ð´Ð°Ñ‡ (Ð½Ð¸Ñ‡ÐµÐ³Ð¾ Ð½Ðµ Ð²Ñ‹Ñ€ÐµÐ·Ð°ÐµÐ¼ â€” LaTeX Ð¾ÑÑ‚Ð°Ñ‘Ñ‚ÑÑ ÐºÐ°Ðº ÐµÑÑ‚ÑŒ) */
function tasksToMarkdown(tasks: Question[], options: DocumentOptions, title = 'Task Sheet'): string {
  const lines: string[] = [];
  lines.push(`# ${title}`, '');

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    lines.push(`${i + 1}) ${t.text ?? ''}`);
    lines.push('');
  }

  if (options.includeSolutions || options.includeAnswers) {
    lines.push(`\\newpage`, `# Solutions and Answers`, '');
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      lines.push(`## Task ${i + 1}`, '');
      const preview = (t.text ?? '').slice(0, 220);
      if (preview) lines.push(preview, '');
      if (options.includeSolutions && t.solution) {
        lines.push(`**Solution.**`, '');
        lines.push(t.solution, '');
      }
      if (options.includeAnswers && t.answer) {
        lines.push(`**Answer.**`, '');
        lines.push(t.answer, '');
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

/** Buffer â†’ ArrayBuffer (Ð´Ð»Ñ ÐºÐ¾Ñ€Ñ€ÐµÐºÑ‚Ð½Ð¾Ð³Ð¾ Blob Ð² ÑÑ€ÐµÐ´Ðµ Node)
 * ÐŸÑ€Ð¸Ð¼ÐµÑ‡Ð°Ð½Ð¸Ðµ: Ð¸Ð·Ð±ÐµÐ³Ð°ÐµÐ¼ ÑÑÑ‹Ð»ÐºÐ¸ Ð½Ð° Ñ‚Ð¸Ð¿ Buffer, Ñ‡Ñ‚Ð¾Ð±Ñ‹ Ð½Ðµ Ñ‚Ñ€ÐµÐ±Ð¾Ð²Ð°Ñ‚ÑŒ @types/node Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ð½Ð¾Ð¹ ÑÐ±Ð¾Ñ€ÐºÐµ
 */
function toPlainText(value: string): string {
  return value
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\n{3,}/g, '\n\n');
}

async function generateDOCXInBrowser(
  tasks: Question[],
  options: DocumentOptions,
  title: string
): Promise<Blob> {
  const paragraphs: Paragraph[] = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
    }),
  ];

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    paragraphs.push(new Paragraph(`${i + 1}) ${toPlainText(task.text ?? '')}`));
    paragraphs.push(new Paragraph(''));
  }

  if (options.includeSolutions || options.includeAnswers) {
    paragraphs.push(
      new Paragraph({
        text: 'Solutions and Answers',
        heading: HeadingLevel.HEADING_1,
      })
    );

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      paragraphs.push(
        new Paragraph({
          text: `Task ${i + 1}`,
          heading: HeadingLevel.HEADING_2,
        })
      );

      if (options.includeSolutions && task.solution) {
        paragraphs.push(new Paragraph(`Solution: ${toPlainText(task.solution)}`));
      }

      if (options.includeAnswers && task.answer) {
        paragraphs.push(new Paragraph(`Answer: ${toPlainText(task.answer)}`));
      }

      paragraphs.push(new Paragraph(''));
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: paragraphs,
      },
    ],
  });

  return Packer.toBlob(doc);
}

function bufferToArrayBuffer(buf: any): ArrayBuffer {
  const ab = new ArrayBuffer(buf.byteLength);
  const view = new Uint8Array(ab);
  view.set(buf);
  return ab;
}

/**
 * Ð£Ð½Ð¸Ð²ÐµÑ€ÑÐ°Ð»ÑŒÐ½Ð°Ñ Ñ„ÑƒÐ½ÐºÑ†Ð¸Ñ: Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ðµ Ð¿Ð¾ÑˆÐ»Ñ‘Ñ‚ POST /api/export Ñ format:'docx' Ð¸ Ð¿Ð¾Ð»ÑƒÑ‡Ð¸Ñ‚ blob;
 * Ð½Ð° ÑÐµÑ€Ð²ÐµÑ€Ðµ (isBrowser===false) Ð²Ñ‹Ð¿Ð¾Ð»Ð½Ð¸Ñ‚ Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½ÑƒÑŽ Ð³ÐµÐ½ÐµÑ€Ð°Ñ†Ð¸ÑŽ Ñ‡ÐµÑ€ÐµÐ· Pandoc (ÐºÐ°Ðº Ñ€Ð°Ð½ÑŒÑˆÐµ).
 */
export async function generateDOCXWithPandoc(
  tasks: Question[],
  options: DocumentOptions,
  title = 'Task Sheet'
): Promise<Blob> {
  if (isBrowser) {
    const payload = { tasks, options, title, format: 'docx' };
    try {
      const resp = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (resp.ok) {
        return await resp.blob();
      }

      const txt = await resp.text().catch(() => '');
      console.warn('Server export unavailable (' + resp.status + '). Falling back to browser DOCX generation. ' + txt);
      return await generateDOCXInBrowser(tasks, options, title);
    } catch (error) {
      console.warn('Server export request failed. Falling back to browser DOCX generation.', error);
      return await generateDOCXInBrowser(tasks, options, title);
    }
  }
  // ----------------- Ð ÐÐÐ¬Ð¨Ð•Ð¨ÐÐ¯Ð¯ Ð¡Ð•Ð Ð’Ð•Ð ÐÐÐ¯ Ð›ÐžÐ“Ð˜ÐšÐ (Node) -----------------
  // Ð•ÑÐ»Ð¸ Ð¼Ñ‹ Ð²Ñ‹Ð·Ð²Ð°Ð½Ñ‹ Ð¸Ð· Node (Ð½Ð°Ð¿Ñ€Ð¸Ð¼ÐµÑ€, Ð¿Ñ€Ð¸ ÑÐµÑ€Ð²ÐµÑ€Ð½Ð¾Ð¹ ÑÐ±Ð¾Ñ€ÐºÐµ), Ð¾ÑÑ‚Ð°Ð²Ð»ÑÐµÐ¼ Ð¾Ñ€Ð¸Ð³Ð¸Ð½Ð°Ð»ÑŒÐ½ÑƒÑŽ Ñ€ÐµÐ°Ð»Ð¸Ð·Ð°Ñ†Ð¸ÑŽ
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { writeFile, readFile, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const mdRaw = tasksToMarkdown(tasks, options, title);
  const md = normalizeMathForPandoc(mdRaw);

  const tmpMd = join(tmpdir(), `tasks_${Date.now()}_${Math.random().toString(36).slice(2)}.md`);
  const tmpDocx = join(tmpdir(), `tasks_${Date.now()}_${Math.random().toString(36).slice(2)}.docx`);

  await writeFile(tmpMd, md, 'utf8');

  try {
    await execFileAsync('pandoc', [
      '-f',
      'markdown+tex_math_dollars+tex_math_single_backslash',
      '-t',
      'docx',
      tmpMd,
      '-o',
      tmpDocx,
      // '--reference-doc=reference.docx', // Ð¿Ñ€Ð¸ Ð¶ÐµÐ»Ð°Ð½Ð¸Ð¸ Ð¼Ð¾Ð¶Ð½Ð¾ Ð´Ð¾Ð±Ð°Ð²Ð¸Ñ‚ÑŒ ÑˆÐ°Ð±Ð»Ð¾Ð½ Word
    ]);

    const buf = (await readFile(tmpDocx)) as unknown as Buffer;
    const ab: ArrayBuffer = bufferToArrayBuffer(buf);

    return new Blob([ab], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  } finally {
    try {
      await unlink(tmpMd);
    } catch {}
    try {
      await unlink(tmpDocx);
    } catch {}
  }
}

// ---------- Ð£Ð½Ð¸Ð²ÐµÑ€ÑÐ°Ð»ÑŒÐ½Ð°Ñ Ð·Ð°Ð³Ñ€ÑƒÐ·ÐºÐ° Ð¸Ð· Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ð° ----------
export async function downloadDocument(
  tasks: Question[],
  format: 'pdf' | 'docx' = 'pdf',
  options: DocumentOptions,
  title: string = 'Task Sheet'
): Promise<void> {
  let blob: Blob;

  if (format === 'pdf') {
    // PDF Ð³ÐµÐ½ÐµÑ€Ð¸Ñ€ÑƒÐµÑ‚ÑÑ Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ðµ (Ñ‚ÐµÐºÑƒÑ‰Ð°Ñ Ñ€ÐµÐ°Ð»Ð¸Ð·Ð°Ñ†Ð¸Ñ Ð¸ÑÐ¿Ð¾Ð»ÑŒÐ·ÑƒÐµÑ‚ KaTeX->PNG)
    blob = await generatePDF(tasks, options, title);
  } else {
    // DOCX: Ð² Ð±Ñ€Ð°ÑƒÐ·ÐµÑ€Ðµ â€” Ð²Ñ‹Ð·Ñ‹Ð²Ð°ÐµÐ¼ ÑÐµÑ€Ð²ÐµÑ€Ð½Ñ‹Ð¹ endpoint; Ð² Node â€” Ð»Ð¾ÐºÐ°Ð»ÑŒÐ½Ð¾ Ñ‡ÐµÑ€ÐµÐ· Pandoc
    blob = await generateDOCXWithPandoc(tasks, options, title);
  }

  if (!isBrowser) {
    // ÐÐ° ÑÐµÑ€Ð²ÐµÑ€Ðµ Ð¼Ñ‹ Ð½Ðµ Ð·Ð°Ð½Ð¸Ð¼Ð°ÐµÐ¼ÑÑ ÑÐºÐ°Ñ‡Ð¸Ð²Ð°Ð½Ð¸ÐµÐ¼ â€” Ð¼Ð¾Ð¶Ð½Ð¾ Ð²ÐµÑ€Ð½ÑƒÑ‚ÑŒ blob Ð¸Ð»Ð¸ Buffer Ð½Ð°Ð¿Ñ€ÑÐ¼ÑƒÑŽ
    return;
  }

  // Ð‘Ñ€Ð°ÑƒÐ·ÐµÑ€: ÑÐºÐ°Ñ‡Ð°Ñ‚ÑŒ
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/\s+/g, '_')}.${format}`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}
