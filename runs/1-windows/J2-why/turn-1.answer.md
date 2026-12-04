The "Pages column temporarily empty" behavior in the Merge tool is by design - it's the expected asynchronous PDF loading flow:

1. When a PDF is added, the row is immediately added to the table with `pages=0` and `loadingStatus=INITIAL`
2. `DefaultPdfLoadService` processes the PDF on a virtual thread: sets status to `LOADING`, parses the PDF via `PDFParser.parse()` (blocking I/O), extracts page count via `document.getNumberOfPages()`, then sets status to `LOADED`
3. The Pages column (`IntColumn.PAGES`) binds to `descriptor.pages()` observable, which updates only after parsing completes
4. The Loading column shows a spinner while parsing (`LOADING` status)

The delay equals the PDF parsing time. For large PDFs this can be noticeable. This is not a bug - it's the intended async behavior keeping the UI responsive during metadata extraction.