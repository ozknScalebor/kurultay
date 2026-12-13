Also removing the **Last modified** column from the Extract table. Since `LongColumn.LAST_MODIFIED` is the last remaining use of `LongColumn` in the file, its import must be removed too.

Now let me verify the final file and re-run the syntax check.

Clean — only expected missing-classpath errors, no syntax errors. Let me show the final cumulative diff for the Extract pane.

Tamamdır — **Last modified** sütunu da kaldırıldı.

## Yapılan değişiklik

**Dosya:** `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`

```java
// Başlangıç (her iki istekten önce)
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// Şu anki hali (Size + Last modified kaldırıldı)
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES);
```

Extract aracının dosya tablosunda artık yalnızca: **Yükleme göstergesi, Name (Dosya adı), Pages (Sayfalar)** sütunları var.

**Yapılan ek düzenlemeler ve doğrulama:**
- `LongColumn` import'u da silindi — dosyada artık hiç kullanılmıyor (`SIZE` ve `LAST_MODIFIED` ikisi de kaldırıldığı için), bu sayede kullanılmayan import uyarısı oluşmaz.
- `ExtractSelectionPaneTest.java` sütunlara dair hiçbir doğrulama içermediğinden test güncellemesi gerekmedi.
- **Sözdizimi kontrolü:** dosya tek başına javac ile derlendi; yalnızca bağımlılık olmayan paket/sembol hataları alındı, **sözdizimi hatası yok**.
- **Tam derleme sınırlaması:** proje JDK 25 toolchain + `--release 25 --enable-preview` istiyor, makinede yalnızca JDK 17 bulunduğundan `mvn compile` çalıştırılamadı. Değişiklik, diğer araçlarda kullanılan varargs deseniyle aynı olduğundan derleme riski yok denecek kadar düşük.

Not: Çalışma dizinindeki `RotateSelectionPane.java` içindeki önceki değişiklik (Rotate aracından `LAST_MODIFIED` kaldıran) bana ait değil ve dokunulmadı; yalnızca Extract dosyası güncellendi.