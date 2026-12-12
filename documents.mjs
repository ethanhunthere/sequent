import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';

const require = createRequire(import.meta.url);
const languagePath = dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'));
const fontPath = fileURLToPath(new URL('./assets/LiberationSans-Regular.ttf', import.meta.url));
const fields = { number: 'Numri', holder: 'Studenti', program: 'Programi', issuer: 'Universiteti', date: 'Data' };

export async function makePdf(claims) {
  const pdf = new PDFDocument({ size: 'A4', margin: 60 });
  pdf.font(fontPath);
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    pdf.on('data', chunk => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  pdf.fontSize(13).text(claims.issuer);
  pdf.moveDown(2).fontSize(30).text('DIPLOME', { align: 'center' });
  pdf.moveDown().fontSize(12).text('Dokument fiktiv për demonstrim.', { align: 'center' }).moveDown(2);
  for (const [key, label] of Object.entries(fields)) pdf.fontSize(16).text(label + ': ' + claims[key]).moveDown(.6);
  pdf.end();
  return done;
}

let reading = false;
async function ocr(buffer) {
  const worker = await createWorker('eng', 1, { langPath: languagePath, cacheMethod: 'none' });
  let timeout;
  try {
    return (await Promise.race([
      worker.recognize(buffer),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('OCR timeout')), 20_000); }),
    ])).data.text;
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}

export async function extract(buffer, type) {
  if (reading) throw new Error('Leximi është i zënë. Provo përsëri pas pak.');
  reading = true;
  try {
    let text;
    if (type === 'application/pdf' && buffer.subarray(0, 5).toString() === '%PDF-') {
      const pdf = new PDFParse({ data: new Uint8Array(buffer), stopAtErrors: true, isEvalSupported: false, maxImageSize: 12_000_000 });
      try {
        const result = await pdf.getText({ partial: [1] });
        text = result.pages[0]?.text?.trim() || '';
        if (!text) {
          const image = await pdf.getScreenshot({ partial: [1], desiredWidth: 2000, imageDataUrl: false, imageBuffer: true });
          if (image.pages[0]?.data) text = await ocr(Buffer.from(image.pages[0].data));
        }
      } finally {
        await pdf.destroy();
      }
    } else if ((type === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
               (type === 'image/jpeg' && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))) {
      text = await ocr(buffer);
    } else {
      throw new Error('Ngarko një PDF, PNG ose JPEG të vlefshëm.');
    }

    const claims = {};
    for (const [key, label] of Object.entries(fields)) {
      claims[key] = text.match(new RegExp('^' + label + '\\s*:\\s*(.+)$', 'im'))?.[1]?.trim()?.slice(0, 120) || '';
    }
    if (!claims.number) {
      claims.number = text.match(/\b[A-Z]{2,8}-[0-9]{4}-[0-9]{3,12}\b/i)?.[0] || '';
    }
    return claims;
  } finally {
    reading = false;
  }
}
