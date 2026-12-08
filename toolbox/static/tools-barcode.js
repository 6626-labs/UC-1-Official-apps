import { tool, text, choice, onDevice } from "./util.js";

export default [
  tool("Barcodes", "barcode", "Make a barcode or QR code", onDevice("barcode"),
    [text("Text or number"), choice("format", "Type", ["QR code", "Code 128", "Code 39", "EAN-13", "EAN-8", "UPC-A", "ITF"])],
    { keywords: "qr ean upc generate" }),
  tool("Barcodes", "barcode-read", "Read a barcode from a picture", onDevice("barcode-read"),
    [{ id: "image", label: "Picture (up to 4 megapixels)", file: true }], { keywords: "qr scan decode screenshot" }),
];
