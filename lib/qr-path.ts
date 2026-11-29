import QRCode from "qrcode";

// A QR code as one SVG path in a size × size grid, drawn server-side so the page ships no QR library.
export type QrPath = { readonly path: string; readonly size: number };

export function qrPath(text: string): QrPath {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  let path = "";
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (modules.get(row, col)) {
        path += `M${col} ${row}h1v1h-1Z`;
      }
    }
  }
  return { path, size: modules.size };
}
