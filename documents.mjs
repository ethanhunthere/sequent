import QRCode from 'qrcode';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';

const require = createRequire(import.meta.url);
const languagePath = dirname(
  require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'),
);
const fontPath = fileURLToPath(new URL('./assets/LiberationSans-Regular.ttf', import.meta.url));
const fields = {
  number: 'Numri',
  holder: 'Studenti',
  program: 'Programi',
  issuer: 'Universiteti',
  date: 'Data',
};

export async function makePdf(claims, verifyUrl) {
  const pdf = new PDFDocument({ size: 'A4', margin: 60 });
  pdf.font(fontPath);
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    pdf.on('data', (chunk) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  pdf.rect(34, 34, 527, 773).lineWidth(1).stroke('#247a72');
  pdf.rect(40, 40, 515, 761).lineWidth(0.4).stroke('#8eb2a9');
  pdf.rect(248, 34, 99, 5).fill('#247a72');
  pdf.fillColor('#247a72').fontSize(11).text('S E Q U E N T', 60, 73, { align: 'center' });
  pdf.fillColor('#123645').fontSize(15).text(claims.issuer, 60, 114, { align: 'center' });
  pdf.fontSize(34).text('DIPLOMË', 60, 200, { align: 'center', characterSpacing: 4 });
  pdf.moveDown().fontSize(12).text('Dokument fiktiv për demonstrim.', { align: 'center' }).moveDown(2);
  for (const [key, label] of Object.entries(fields)) {
    const line = label + ': ' + claims[key];
    const size = verifyUrl ? 17 : 16;
    const width = pdf.fontSize(size).widthOfString(line);
    pdf.fontSize(Math.min(size, (size * 470) / width)).text(line, { lineBreak: false });
    pdf.x = 60;
    pdf.y += 39;
  }
  pdf.moveTo(60, 540).lineTo(535, 540).lineWidth(0.6).stroke('#8eb2a9');
  pdf
    .fillColor('#247a72')
    .fontSize(10)
    .text('SEQUENT     /     CREDENTIAL VERIFICATION', 60, 754, { align: 'center' });
  if (verifyUrl) {
    const qr = await QRCode.toBuffer(verifyUrl, { width: 420, errorCorrectionLevel: 'M' });
    pdf.image(qr, 60, 575, { width: 128, link: verifyUrl });
    pdf
      .fontSize(14)
      .fillColor('#065a58')
      .text('Verifiko diplomën  /  Verify diploma', 208, 606, { link: verifyUrl, underline: true });
    pdf
      .fillColor('#445b68')
      .fontSize(11)
      .text('Scan the code and compare all five fields with the registered record.', 208, 641, {
        width: 265,
        lineGap: 3,
      });
  }
  pdf.end();
  return done;
}

let reading = false;
async function ocr(buffer) {
  const worker = await createWorker('eng', 1, { langPath: languagePath, cacheMethod: 'none' });
  let timeout;
  try {
    return (
      await Promise.race([
        worker.recognize(buffer),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('OCR timeout')), 20_000);
        }),
      ])
    ).data.text;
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
      const pdf = new PDFParse({
        data: new Uint8Array(buffer),
        stopAtErrors: true,
        isEvalSupported: false,
        maxImageSize: 12_000_000,
      });
      try {
        const result = await pdf.getText({ partial: [1] });
        text = result.pages[0]?.text?.trim() || '';
        if (!text) {
          const image = await pdf.getScreenshot({
            partial: [1],
            // Keep typical 1800px-tall A4 scans near native resolution for OCR.
            desiredWidth: 1273,
            imageDataUrl: false,
            imageBuffer: true,
          });
          if (image.pages[0]?.data) text = await ocr(Buffer.from(image.pages[0].data));
        }
      } finally {
        await pdf.destroy();
      }
    } else if (
      (type === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
      (type === 'image/jpeg' && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
    ) {
      text = await ocr(buffer);
    } else {
      throw new Error('Ngarko një PDF, PNG ose JPEG të vlefshëm.');
    }

    const claims = {};
    for (const [key, label] of Object.entries(fields)) {
      claims[key] =
        text
          .match(new RegExp('^' + label + '\\s*:\\s*(.+)$', 'im'))?.[1]
          ?.trim()
          ?.slice(0, 120) || '';
    }
    if (!claims.number) {
      claims.number = text.match(/\b[A-Z]{2,8}-[0-9]{4}-[0-9]{3,12}\b/i)?.[0] || '';
    }
    return claims;
  } finally {
    reading = false;
  }
}
