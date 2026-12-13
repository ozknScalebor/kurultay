This is the PDFsam project. Let me search the selection table code for where the page count is read.

The selection table lives in `pdfsam-ui-components/.../selection`. Now let me find where the page count is actually loaded.

Found the model. Now let me find where the page count is actually read from the PDF file.

Let me read the descriptor file directly to understand how pages are tracked.

Found it. Let me verify by reading the loader class and how the table displays it.

Let me quickly check the load service that feeds the loader, to complete the chain.

The answer is clear now. Here is the complete chain:

## Answer: `DefaultSAMBoxLoader`

The page count of a PDF added to the selection table is read in the **`DefaultSAMBoxLoader`** class (`pdfsam-service` module, `org.pdfsam.service.pdf` package):

```java
// pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultSAMBoxLoader.java:43
public class DefaultSAMBoxLoader implements PdfLoader<PDDocument> {
    @Override
    public void accept(PDDocument document, PdfDocumentDescriptor descriptor) {
        descriptor.pages(document.getNumberOfPages());   // ← page count is read here
        ...
    }
}
```

## Flow (Chain of events)

1. **`SelectionTable`** (`pdfsam-ui-components`, `org.pdfsam.ui.components.selection.multiple`) — when a file is added to the table, it publishes a `PdfLoadRequest`.
2. **`PdfLoadController`** (`pdfsam-service`) — receives the request and triggers the actual loading on a single-threaded `ExecutorService`.
3. **`DefaultPdfLoadService`** (`pdfsam-service`) — opens the document with SAMBox (Sejda's PDFBox fork) and runs the registered `PdfLoader` consumers.
4. **`DefaultSAMBoxLoader`** — calls `document.getNumberOfPages()` and writes the value into `PdfDocumentDescriptor.pages(...)` (this property is in `pdfsam-model`).
5. **`IntColumn.PAGES`** (`pdfsam-ui-components`) — the table's "Pages" column displays this value by reading `data.descriptor().pages()`. (The count isn't read at the moment the column is drawn; it is read once in the background by the loader and displayed as the table updates reactively.)