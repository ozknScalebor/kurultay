Extract aracının dosya tablosundan Size sütununu kaldıracağım. Önce ilgili dosyaları okuyayım — merge'de aynı değişiklik yapılmıştı, deseni ona bakarak uygulayacağım.

Merge'deki desen net: `LongColumn.SIZE` kaldırılıyor. Extract'te Size'ı kaldırıp `LAST_MODIFIED`'ı tutuyorum, dolayısıyla `LongColumn` importu kalıyor. Önce extract testlerinde Size'a referans var mı kontrol edeyim:

Testlerde Size sütununa referans yok. Değişikliği yapıyorum:

Şimdi derleme doğrulaması yapayım (belleğe göre: `-am` gerekli, `-P-ci-javafx-provided` devre dışı bırakılmalı):

Derleme `pdfsam-i18n`'de bilinen bir yerel ortam sorununa takıldı (gettext eksik). Bellekteki çözüme bakıyorum:

Bilinen sorun: gettext yerel makinede yok, `Messages_iw.properties` placeholder'ı her derleme öncesi yeniden oluşturulmalı. Oluşturup derlemeyi tekrarlıyorum:

Derleme başarılı. Extract modülünün test sınıflarını kontrol edip sadece onları çalıştırayım:

`ExtractSelectionPaneTest` var — sütunlara dair bir iddia içerip içermediğine bakayım:

Test sütunları doğrudan kontrol etmiyor ama kurucuyu çalıştırıyor. Extract modülünün testlerini çalıştırayım (upstream modüllerde test atlanacak şekilde):

Placeholder bir önceki başarılı derlemede tükendi (bellekte not edilmişti). Yeniden oluşturup testleri tekrar çalıştırıyorum:

Testler geçti (çıkış kodu 0; günlükteki `ERROR ... message` satırı `conversionException` testinin bilerek tetiklediği log). Bellekteki sütun durumu kaydını güncelleyeyim:

Bellek dosyasının gövdesini de güncelleyeyim:

Tamamlandı. Extract aracının dosya tablosundan Size sütunu kaldırıldı.

**Değişiklik** — `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, FileColumn.FOLDER,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
```

- `LongColumn.SIZE` listeden çıkarıldı; merge'deki kalıbın aynısı.
- `LongColumn` importu korundu (`LongColumn.LAST_MODIFIED` hâlâ kullanımda).
- Sütun sırası artık: Loading, Name, Folder, Pages, Last modified.

**Doğrulama:**
- `mvn -q -P-ci-javafx-provided -am -pl pdfsam-tools/pdfsam-extract -DskipTests test-compile` → başarılı.
- Extract modülünün üç test sınıfı (`ExtractSelectionPaneTest`, `ExtractParametersBuilderTest`, `ExtractOptionsPaneTest`) geçti (çıkış kodu 0). Günlükteki `ERROR ... message` satırı `conversionException` testinin bilerek tetiklediği kayıt, hata değil.
- Yerel gettext eksikliği nedeniyle `Messages_iw.properties` placeholder'ını yeniden oluşturmam gerekti (bilinen makine kısıtı, repo değişikliği değil).

Test sütunlara doğrudan iddia içermiyor; çarpan değişikliği yok. İsterseniz bir sonraki adım olarak extract'ten `Last modified`'ı da kaldırabilirim.