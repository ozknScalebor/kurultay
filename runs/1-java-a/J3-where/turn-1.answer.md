## Answer

The page count is read by the **SAMBox-based PDF loader in the `pdfsam-service` module** — specifically **`DefaultSAMBoxLoader`** (the loader behind `DefaultPdfLoadService`), located in the `org.pdfsam.service.pdf` package of `pdfsam-service`.

### Evidence from the tests

The integration-style test `pdfsam-service/src/test/java/org/pdfsam/service/pdf/SAMBoxPdfLoadServiceTest.java` shows exactly where the page count is populated. In its `load()` test:

1. A `PdfDocumentDescriptor` is created for the test PDF (`PdfDocumentDescriptor.newDescriptorNoPassword(testFile.toFile())`).
2. Its status is moved to `REQUESTED` and the load service is invoked:
   ```java
   victim.load(toLoad, RequiredPdfData.DEFAULT);
   ```
3. After the asynchronous load completes (status becomes `PdfDescriptorLoadingStatus.LOADED`), the page count is available on the descriptor:
   ```java
   assertEquals(2, item.pages().getValue().intValue());
   ```

So the page count is read into the **`pages()` observable property of `PdfDocumentDescriptor`** (`pdfsam-model`), but the actual reading of the document and page count is performed by the SAMBox loader (`DefaultSAMBoxLoader`) running on the background executor of `pdfsam-service` — consistent with the architecture's "PDF input selection and document loading" flow, where `pdfsam-service` background executors load PDF documents and deliver results (events/properties) consumed by the UI selection table.