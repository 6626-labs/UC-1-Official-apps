# PDF Editor

Documents are kept on the device with their versions. The PDF engine (PDFium,
as WebAssembly, see `static/engine/SOURCE.txt`) runs in the host browser, so
the device never parses a PDF.

    go test ./pdfeditor && (cd pdfeditor && node --test engine.test.mjs)

Built so far: library with versions and Recently deleted; viewing, search,
bookmarks; highlight, underline, strike out, notes, rectangles, drawing; adding
text and pictures; page numbers, headers, footers, watermarks and Bates
numbers; rotating, moving, deleting, inserting and extracting pages; filling
forms; true redaction with a check; passwords; document details; flatten;
export to PDF, text and PNG; printing; picture to PDF.

Not built yet (see DESIGN.md): certificate signatures and timestamps,
editing existing text, OCR, compare, form creation, optimize, link editing,
sanitizing hidden content, Office conversion.

Be aware: earlier versions keep what a later redaction or password removed.
This design caches nothing on the host (`Cache-Control: no-store`), so the
4.6 MB engine loads again each time the app is opened.
