**Answer:**

The page count of a PDF file added to the selection table is **read (parsed) in the `pdfsam-service` module**, specifically inside **`DefaultPdfLoadService`** (the `PdfLoaderService` implementation that uses Sejda/SAMBox). The value is then stored in the domain model **`PdfDocumentDescriptor`** (in `pdfsam-model`) and finally displayed by the selection table component in `pdfsam-ui-components`.

**Detailed flow (supported by the project context):**

1. **Parsing / Reading the page count** – `pdfsam-service/src/main/java/org/pdfsam/service/pdf/DefaultPdfLoadService.java`  
   The service loads the PDF via Sejda/SAMBox, extracts metadata including the page count, and writes it into a `PdfDocumentDescriptor`.  
   *Evidence:* The integration test `pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java` (lines 51–110) calls `victim.load(...)` and then asserts `item.pages().getValue().intValue()` (e.g., `assertEquals(2, …)`), proving the page count is produced here.

2. **Holding the value** – `pdfsam-model/src/main/java/org/pdfsam/model/PdfDocumentDescriptor.java`  
   The immutable descriptor exposes the page count through its `pages()` property (an `ObservableValue<Integer>`).

3. **Display in the selection table** – `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/PdfSelectionTable.java` (or `PdfSelectionTableView`)  
   The table binds its “pages” column to `PdfDocumentDescriptor.pages()` and updates on the JavaFX thread after the background load completes (`Platform.runLater()`).

**Summary:**  
**Class that reads the page count from the file:** `DefaultPdfLoadService` (in `pdfsam-service`).  
**Class that holds the value for the UI:** `PdfDocumentDescriptor` (in `pdfsam-model`).  
**Class that shows it in the selection table:** `PdfSelectionTable` (in `pdfsam-ui-components`).