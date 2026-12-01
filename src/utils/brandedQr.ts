import QRCode from 'qrcode';

/**
 * Generates a high-fidelity QR code PNG data URL with:
 * - Medium error correction (Level "M") for larger, bolder modules without a center logo
 * - Dark modules in #0F172A on pure #FFFFFF background
 * - Generous quiet-zone margin of 4
 * - Clean, pure optical modules for instant decoding on desktop webcams and mobile cameras
 */
export async function generateBrandedQrDataUrl(
  payload: string,
  size: number = 360
): Promise<string> {
  const targetSize = Math.max(120, size);

  if (typeof document === 'undefined') {
    return QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 4,
      width: targetSize,
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    });
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;

  await QRCode.toCanvas(canvas, payload, {
    errorCorrectionLevel: 'M',
    margin: 4,
    width: targetSize,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
  });

  return canvas.toDataURL('image/png');
}
