`ExtractSelectionPane` içindeki `Last modified` sütununu kaldırıyorum. Bu, `LongColumn` importunu da kullanılmaz hale getirecektir, bu yüzden onu da kaldıracağım.

Multi-line metinle tekrar CRLF sorunuyla karşılaştım — bu sefer satır içi düzenlemeler ve açık `\r\n` kullanacağım:

Sütun düzenlemesi başarılı oldu. Artık kullanılmayan `LongColumn` import satırını Python ile temiz bir şekilde kaldırayım:

Şimdi dosyanın son halini doğruluyorum:

Temiz. Bir küçük düzeltme: çağrı artık tek satıra sığıyor (108 karakter < 120), bu yüzden spotless/palantir biçimlendirmesine uygun olması için satır birleştireceğim:

Son kontrol — extract modülünde kalan `LongColumn`/`LAST_MODIFIED` referansı var mı:

Tamamlandı. Extract aracının dosya tablosundan **Last modified** sütunu da kaldırıldı.

## Yapılan değişiklikler

**Dosya:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`

1. **Sütun kaldırıldı** — tablo artık şu şekilde oluşturuluyor:

   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES);
   ```

   Tabloda geriye kalan sütunlar: **Name** ve **Pages** (yanı sıra sabit index ve yükleme göstergesi sütunları).

2. **Kullanılmayan import temizlendi** — `LongColumn` artık hiçbir yerde kullanılmadığı için `org.pdfsam.ui.components.selection.multiple.LongColumn` importu silindi.

3. **Biçim düzeltmesi** — constructor çağrısı artık 120 karakterin altına sığdığı için tek satıra birleştirildi (spotless/palantir formatıyla uyumlu).

## Doğrulama

- `pdfsam-extract` modülünün tamamında `LongColumn` veya `LAST_MODIFIED` referansı kalmadı.
- Test dosyası (`ExtractSelectionPaneTest`) bu sütunlara bağlı değil, güncelleme gerekmedi.
- Diğer araçlar (merge, split vb.) kendi `LongColumn.LAST_MODIFIED` kullanımlarına devam ediyor; değişiklik yalnızca Extract aracına özgü.