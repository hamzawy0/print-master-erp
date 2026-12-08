export interface CompanyBranding {
  logoDataUrl: string | null;
  stampDataUrl: string | null;
  invoiceTerms: string;
  invoiceHeaderNote: string;
  showLogoOnPrint: boolean;
  showStampOnPrint: boolean;
}

export function parseCompanyBranding(company?: Record<string, unknown> | null): CompanyBranding {
  const defaults: CompanyBranding = {
    logoDataUrl: null,
    stampDataUrl: null,
    invoiceTerms: '',
    invoiceHeaderNote: '',
    showLogoOnPrint: true,
    showStampOnPrint: true,
  };
  if (!company) return defaults;
  const raw = company.print_settings_json;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as Partial<CompanyBranding>;
      return {
        logoDataUrl: typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : null,
        stampDataUrl: typeof parsed.stampDataUrl === 'string' ? parsed.stampDataUrl : null,
        invoiceTerms: typeof parsed.invoiceTerms === 'string' ? parsed.invoiceTerms : '',
        invoiceHeaderNote: typeof parsed.invoiceHeaderNote === 'string' ? parsed.invoiceHeaderNote : '',
        showLogoOnPrint: parsed.showLogoOnPrint !== false,
        showStampOnPrint: parsed.showStampOnPrint !== false,
      };
    } catch {
      return defaults;
    }
  }
  return defaults;
}

/** Resize & compress an uploaded image file to a lightweight PNG/WebP data URL (max 600px) */
export function compressImageToDataUrl(file: File, maxDim = 500): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ملف الصورة غير صالح'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas غير مدعوم'));
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        // Preserve PNG transparency for stamps & logos
        resolve(canvas.toDataURL('image/png'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
