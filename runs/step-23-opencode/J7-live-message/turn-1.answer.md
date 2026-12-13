The build failure is in an unrelated module (pdfsam-i18n's Hebrew properties rename). Let me try compiling just the extract module:

`LongColumn.LAST_MODIFIED` is still used, so I need to keep the import:

Compiles. Now running the module's tests:

Tamamlandı. Extract aracının dosya tablosundan **Size** sütununu kaldırdım:

- `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:45` – sütun listesinden `LongColumn.SIZE` çıkarıldı (`LAST_MODIFIED` için `LongColumn` import'u korundu).

Modül derlendi ve testleri geçti.