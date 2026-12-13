Last modified sütununu (`LongColumn.LAST_MODIFIED`) da kaldırıyorum; bu sırada `LongColumn` import'u kullanılmaz hale geleceği için onu da sileceğim:

Derlemeyi tekrar deneyeyim:

Kabuk yine başlatılamadı. Son dosya durumunu kontrol edeyim:

Tamamlandı. **Last Modified sütunu da kaldırıldı.**

## Değişiklik

`pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`:

1. Kurucudan `LongColumn.LAST_MODIFIED` çıkarıldı:
```java
public ExtractSelectionPane(String ownerModule) {
    super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
            IntColumn.PAGES);
}
```
2. Artık kullanılmayan `org.pdfsam.ui.components.selection.multiple.LongColumn` import'u silindi.

Tabloda artık yalnızca **Name** ve **Pages** sütunları var (öncesinde loading göstergesi dahil).

## Doğrulama durumu

- ⚠️ Derleme doğrulaması yine çalıştırılamadı: ortamda `cmd.exe` başlatılamıyor (`spawn cmd.exe ENOENT`). Değişiklik yalnızca varargs listeden bir sabit çıkarma + kullanılmayan import temizliği; imza veya mantık değişikliği yok.
- Test tarafı bu sütunlara bağımlı değil, test güncellemesi gerekmedi.