import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { formatDisplayDate, formatMoney } from '@print-master/shared';
import { AppDb, execute, queryAll, queryOne } from '../db/connection.js';

// Arabic Contextual Presentation Forms-B table [isolated, final, initial, medial]
const ARABIC_FORMS: Record<number, [number, number, number, number]> = {
  0x0621: [0xfe80, 0xfe80, 0xfe80, 0xfe80], // ء
  0x0622: [0xfe81, 0xfe82, 0xfe81, 0xfe82], // آ
  0x0623: [0xfe83, 0xfe84, 0xfe83, 0xfe84], // أ
  0x0624: [0xfe85, 0xfe86, 0xfe85, 0xfe86], // ؤ
  0x0625: [0xfe87, 0xfe88, 0xfe87, 0xfe88], // إ
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], // ئ
  0x0627: [0xfe8d, 0xfe8e, 0xfe8d, 0xfe8e], // ا
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], // ب
  0x0629: [0xfe93, 0xfe94, 0xfe93, 0xfe94], // ة
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98], // ت
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], // ث
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], // ج
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], // ح
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8], // خ
  0x062f: [0xfea9, 0xfeaa, 0xfea9, 0xfeaa], // د
  0x0630: [0xfeab, 0xfeac, 0xfeab, 0xfeac], // ذ
  0x0631: [0xfead, 0xfeae, 0xfead, 0xfeae], // ر
  0x0632: [0xfeaf, 0xfeb0, 0xfeaf, 0xfeb0], // ز
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], // س
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], // ش
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], // ص
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0], // ض
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4], // ط
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], // ظ
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc], // ع
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0], // غ
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], // ف
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8], // ق
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc], // ك
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0], // ل
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], // م
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8], // ن
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], // ه
  0x0648: [0xfeed, 0xfeee, 0xfeed, 0xfeee], // و
  0x0649: [0xfeef, 0xfef0, 0xfeef, 0xfef0], // ى
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4], // ي
};

const NON_JOINING_NEXT = new Set([
  0x0621, 0x0622, 0x0623, 0x0624, 0x0625, 0x0627, 0x0629, 0x062f, 0x0630, 0x0631, 0x0632, 0x0648, 0x0649,
]);

export function shapeArabicForPdf(text: string): string {
  const hasArabic = /[\u0600-\u06FF]/.test(text);
  if (!hasArabic) return text;

  const chars = Array.from(text);
  const shaped: string[] = [];

  for (let i = 0; i < chars.length; i++) {
    const code = chars[i].charCodeAt(0);
    const form = ARABIC_FORMS[code];
    if (!form) {
      shaped.push(chars[i]);
      continue;
    }
    const prevCode = i > 0 ? chars[i - 1].charCodeAt(0) : 0;
    const nextCode = i + 1 < chars.length ? chars[i + 1].charCodeAt(0) : 0;
    const prevConnects = Boolean(ARABIC_FORMS[prevCode]) && !NON_JOINING_NEXT.has(prevCode);
    const nextConnects = Boolean(ARABIC_FORMS[nextCode]) && !NON_JOINING_NEXT.has(code);

    let glyph = form[0];
    if (prevConnects && nextConnects) glyph = form[3];
    else if (prevConnects) glyph = form[1];
    else if (nextConnects) glyph = form[2];
    shaped.push(String.fromCharCode(glyph));
  }

  // Visual RTL reversal for LTR PDFKit text cursor while preserving LTR numbers/Latin tokens
  const tokens = shaped.join('').match(/([A-Za-z0-9.,:/\-_]+|\s+|[^\sA-Za-z0-9.,:/\-_]+)/g) ?? [];
  return tokens
    .reverse()
    .map((tok) => (/^[A-Za-z0-9.,:/\-_\s]+$/.test(tok) ? tok : Array.from(tok).reverse().join('')))
    .join('');
}

function findArabicTtfFont(): string | null {
  const candidates = [
    'C:\\Windows\\Fonts\\arial.ttf',
    'C:\\Windows\\Fonts\\tahoma.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function generateInvoicePdfBuffer(
  db: AppDb,
  salesInvoiceId: number
): Promise<{ buffer: Buffer; fileName: string; docNo: string }> {
  const settings = queryOne<{
    company_name: string;
    press_name: string;
    address: string | null;
    phones_json: string;
    email: string | null;
    tax_reg_no: string | null;
  }>(db, `SELECT * FROM company_settings WHERE id = 1`);

  const inv = queryOne<{
    id: number;
    doc_no: string;
    invoice_date: string;
    due_date: string;
    payment_mode: string;
    subtotal_minor: number;
    line_discount_minor: number;
    invoice_discount_minor: number;
    tax_minor: number;
    total_minor: number;
    paid_minor: number;
    remaining_minor: number;
    customer_name: string;
    customer_code: string;
    customer_phone: string | null;
    customer_address: string | null;
    customer_tax_no: string | null;
    notes: string | null;
  }>(
    db,
    `SELECT si.*, c.name AS customer_name, c.code AS customer_code,
            c.phone_primary AS customer_phone, c.address AS customer_address, c.tax_reg_no AS customer_tax_no
     FROM sales_invoices si
     JOIN customers c ON c.id = si.customer_id
     WHERE si.id = ?`,
    salesInvoiceId
  );

  if (!inv) throw new Error('فاتورة المبيعات غير موجودة');

  const lines = queryAll<{
    item_code: string;
    item_name: string;
    uom_name: string;
    qty_scaled: number;
    unit_price_minor: number;
    discount_minor: number;
    tax_minor: number;
    line_total_minor: number;
  }>(
    db,
    `SELECT sil.*, i.code AS item_code, i.name AS item_name, u.name_ar AS uom_name
     FROM sales_invoice_lines sil
     JOIN items i ON i.id = sil.item_id
     JOIN units_of_measure u ON u.id = sil.uom_id
     WHERE sil.sales_invoice_id = ?`,
    salesInvoiceId
  );

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve({
        buffer: Buffer.concat(chunks),
        fileName: `${inv.doc_no}.pdf`,
        docNo: inv.doc_no,
      });
    });
    doc.on('error', reject);

    const fontPath = findArabicTtfFont();
    if (fontPath) {
      doc.registerFont('ArabicMain', fontPath);
      doc.font('ArabicMain');
    }

    const t = (s: string) => shapeArabicForPdf(s);

    doc.fontSize(18).text(t(settings?.company_name ?? 'PRINT MASTER ERP'), { align: 'right' });
    doc.fontSize(11).text(t(`${settings?.press_name ?? ''} | ${settings?.address ?? ''}`), { align: 'right' });
    if (settings?.tax_reg_no) {
      doc.fontSize(10).text(t(`الرقم الضريبي: ${settings.tax_reg_no}`), { align: 'right' });
    }
    doc.moveDown(0.7);
    doc.fontSize(15).text(t(`فاتورة مبيعات رقم: ${inv.doc_no}`), { align: 'center' });
    doc.moveDown(0.5);

    doc.fontSize(10);
    doc.text(t(`العميل: ${inv.customer_name} (${inv.customer_code})`), { align: 'right' });
    doc.text(t(`تاريخ الإصدار: ${formatDisplayDate(inv.invoice_date)}  |  تاريخ الاستحقاق: ${formatDisplayDate(inv.due_date)}`), { align: 'right' });
    if (inv.customer_phone) doc.text(t(`الهاتف: ${inv.customer_phone}`), { align: 'right' });
    doc.moveDown(0.8);

    doc.fontSize(10).text(t('بنود الفاتورة:'), { align: 'right' });
    doc.moveDown(0.3);
    for (const l of lines) {
      const qtyStr = (l.qty_scaled / 1_000_000).toFixed(2);
      const lineStr = `${l.item_name} (${l.item_code}) | الكمية: ${qtyStr} ${l.uom_name} | السعر: ${formatMoney(l.unit_price_minor)} | الصافي: ${formatMoney(l.line_total_minor)}`;
      doc.fontSize(9.5).text(t(lineStr), { align: 'right' });
    }

    doc.moveDown(1);
    doc.fontSize(11).text(t(`الإجمالي الفرعي: ${formatMoney(inv.subtotal_minor)}`), { align: 'right' });
    doc.text(t(`إجمالي الخصومات: ${formatMoney(inv.line_discount_minor + inv.invoice_discount_minor)}`), { align: 'right' });
    doc.text(t(`الضرائب: ${formatMoney(inv.tax_minor)}`), { align: 'right' });
    doc.fontSize(13).text(t(`صافي الفاتورة: ${formatMoney(inv.total_minor)}`), { align: 'right' });
    doc.fontSize(10).text(t(`المدفوع: ${formatMoney(inv.paid_minor)}  |  المتبقي: ${formatMoney(inv.remaining_minor)}`), { align: 'right' });

    doc.end();
  });
}

export function buildWhatsappInvoiceMessage(
  db: AppDb,
  salesInvoiceId: number
): {
  customerId: number;
  customerName: string;
  phone: string;
  docNo: string;
  messageBody: string;
  clickToChatUrl: string;
} {
  const settings = queryOne<{ company_name: string }>(
    db,
    `SELECT company_name FROM company_settings WHERE id = 1`
  );
  const inv = queryOne<{
    id: number;
    doc_no: string;
    customer_id: number;
    invoice_date: string;
    due_date: string;
    total_minor: number;
    paid_minor: number;
    remaining_minor: number;
    customer_name: string;
    phone_primary: string | null;
  }>(
    db,
    `SELECT si.*, c.name AS customer_name, c.phone_primary
     FROM sales_invoices si
     JOIN customers c ON c.id = si.customer_id
     WHERE si.id = ?`,
    salesInvoiceId
  );
  if (!inv) throw new Error('فاتورة المبيعات غير موجودة');

  const rawPhone = (inv.phone_primary ?? '').replace(/[^\d+]/g, '');
  const normalizedPhone = rawPhone.startsWith('0') && rawPhone.length === 11
    ? `2${rawPhone}`
    : rawPhone.replace(/^\+/, '');

  const messageBody = [
    `تحية طيبة من ${settings?.company_name ?? 'PRINT MASTER ERP'}،`,
    `الأستاذ/ة: ${inv.customer_name}`,
    `رقم الفاتورة: ${inv.doc_no}`,
    `التاريخ: ${inv.invoice_date}`,
    `إجمالي القيمة: ${formatMoney(inv.total_minor)}`,
    `المدفوع: ${formatMoney(inv.paid_minor)}`,
    `المتبقي: ${formatMoney(inv.remaining_minor)}`,
    `تاريخ الاستحقاق: ${inv.due_date}`,
  ].join('\n');

  const clickToChatUrl = `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(messageBody)}`;

  return {
    customerId: inv.customer_id,
    customerName: inv.customer_name,
    phone: normalizedPhone,
    docNo: inv.doc_no,
    messageBody,
    clickToChatUrl,
  };
}

export async function dispatchWhatsappDocument(
  db: AppDb,
  params: {
    entityType: 'SALES_INVOICE' | 'RECEIPT_VOUCHER' | 'QUOTATION' | 'CUSTOMER_STATEMENT';
    entityId: number;
    customerId: number;
    phone: string;
    docNo: string;
    messageBody: string;
    channel: 'CLOUD_API' | 'CLICK_TO_CHAT';
    userId: number;
    storageDir: string;
  }
) {
  const now = new Date().toISOString();
  let pdfAttachmentId: number | null = null;
  let providerMessageId: string | null = null;
  let status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'OPENED_CLICK_TO_CHAT' =
    'OPENED_CLICK_TO_CHAT';
  let errorMessage: string | null = null;

  if (params.channel === 'CLICK_TO_CHAT') {
    // STRICT RULE (Section 20): NEVER log opening WhatsApp app / wa.me link as SENT!
    status = 'OPENED_CLICK_TO_CHAT';
  } else {
    // Generate PDF attachment if invoice
    if (params.entityType === 'SALES_INVOICE') {
      const pdf = await generateInvoicePdfBuffer(db, params.entityId);
      const waDir = path.join(params.storageDir, 'whatsapp_pdfs');
      fs.mkdirSync(waDir, { recursive: true });
      const storedPath = path.join(waDir, `${Date.now()}_${pdf.fileName}`);
      fs.writeFileSync(storedPath, pdf.buffer);
      const sha256 = crypto.createHash('sha256').update(pdf.buffer).digest('hex');
      const attRes = execute(
        db,
        `INSERT INTO attachments (entity_type, entity_id, file_name, stored_path, mime_type, file_size_bytes, sha256_hash, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?)`,
        params.entityType,
        params.entityId,
        pdf.fileName,
        storedPath,
        pdf.buffer.byteLength,
        sha256,
        params.userId,
        now
      );
      pdfAttachmentId = attRes.lastInsertRowid;
    }

    const settingsRow = queryOne<{ whatsapp_settings_json: string }>(
      db,
      `SELECT whatsapp_settings_json FROM company_settings WHERE id = 1`
    );
    const waCfg = JSON.parse(settingsRow?.whatsapp_settings_json ?? '{}') as {
      phoneNumberId?: string;
      accessToken?: string;
      apiVersion?: string;
    };

    if (!waCfg.phoneNumberId || !waCfg.accessToken) {
      status = 'FAILED';
      errorMessage = 'إعدادات WhatsApp Business Platform API (Phone Number ID / Access Token) غير مكتملة';
    } else {
      try {
        const version = waCfg.apiVersion || 'v21.0';
        const resp = await fetch(
          `https://graph.facebook.com/${version}/${waCfg.phoneNumberId}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${waCfg.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to: params.phone,
              type: 'text',
              text: { body: params.messageBody },
            }),
          }
        );
        const data = (await resp.json()) as {
          messages?: Array<{ id: string }>;
          error?: { message?: string };
        };
        if (resp.ok && data.messages?.[0]?.id) {
          status = 'SENT';
          providerMessageId = data.messages[0].id;
        } else {
          status = 'FAILED';
          errorMessage = data.error?.message ?? `HTTP ${resp.status}`;
        }
      } catch (err) {
        status = 'FAILED';
        errorMessage = err instanceof Error ? err.message : 'تعذر الاتصال بخادم واتساب';
      }
    }
  }

  const logRes = execute(
    db,
    `INSERT INTO whatsapp_logs (
      entity_type, entity_id, doc_no, customer_id, recipient_phone, channel,
      message_body, pdf_attachment_id, provider_message_id, status, error_message, sent_by, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params.entityType,
    params.entityId,
    params.docNo,
    params.customerId,
    params.phone,
    params.channel,
    params.messageBody,
    pdfAttachmentId,
    providerMessageId,
    status,
    errorMessage,
    params.userId,
    now
  );

  return {
    logId: logRes.lastInsertRowid,
    status,
    providerMessageId,
    pdfAttachmentId,
    errorMessage,
  };
}
