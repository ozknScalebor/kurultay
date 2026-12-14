İyi, önce rotate aracının dosya tablosunu inceleyip planı hazırlayacağım; hiçbir değişiklik yapmayacağım.

Değişiklik noktası net: kolon `RotateSelectionPane` kurucusuna parametre olarak geçiliyor. Tablonun kolonları dinamik kurgulayı kurgulamadığını ve test etkisini doğrulamak için ilgili dosyalara bakıyorum.

Son bir kontrol: `RotateSelectionPaneTest` içeriğine bakıp planı yazıyorum.

Plan öncesi son doğrulama: `SelectionTable` workspace kayıt/geri yüklemede kolonlara indeksle mi, başlıkla mı erişiyor diye kontrol ediyorum.

İnceleme tamam — hiçbir değişiklik yapmadım. İşte plan:

## Plan: Rotate aracının dosya tablosundan "Last modified" (Modified) kolonunu kaldırmak

### Bulgu
Kolon paylaşılan bir enum değil, rotate'e özel kurulum: `RotateSelectionPane` kurucusu tabloya kolon listesini parametre olarak geçiriyor:

- `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:49-53`
  - Mevcut kolonlar: `LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn`, `LongColumn.LAST_MODIFIED`
- `LongColumn.LAST_MODIFIED` ("Modified" başlıklı kolon) `pdfsam-ui-components`'ta tanımlı ortak bir enum; merge, extract ve alternate-mix araçları da kullanıyor — **onlara dokunulmayacak**.

### Değişiklik (tek dosya)
`RotateSelectionPane.java` kurucusundaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını kaldır:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

- `LongColumn` import'u kalır (`LongColumn.SIZE` hâlâ kullanımda).
- Başka dosya değişikliği gerekmez: `SelectionTable` kolonları yalnızca geçirilen listeden kuruyor (`SelectionTable.java:142-143`).

### Etki analizi (yapıldı)
- **Testler:** `RotateSelectionPaneTest` kolonlara hiç referans vermiyor; ortak `LongColumnTest` ve `SelectionTable*Test` enum'u test ediyor, etkilenmez. Ek test gerekmiyor (istersen pane testine "Modified kolonu yok" iddiası eklenebilir, ama minimal tutmayı öneriyorum).
- **Workspace geri yükleme:** `saveStateTo/restoreStateFrom` yalnızca dosya yolu, şifre, sayfa aralığı gibi satır verilerini kaydediyor; kolon yapısına bağımlılık yok.
- **Diğer araçlar:** Merge/extract/alternate-mix kendi kolon listelerini geçirdiği için etkilenmez.

### Doğrulama
Bu makinedeki bilinen build kısıtlarıyla (Maven JDK 25 üzerinde + `-P '!ci-javafx-provided'`):

```
mvn -pl pdfsam-tools/pdfsam-rotate test -P '!ci-javafx-provided' -t <jdk25-toolchains>
```

Upstream modüller local repoda kurulu değilse önce `-DskipTests` ile install gerekir. Not: UI testleri bu makinede ortamdan ötürü flaky olabilir; bu değişiklik UI iskeletine dokunmadığı için en azından derleme + rotate modülü testlerinin geçmesi yeterli sinyal.

Onaylarsan tek satırlık düzenlemeyi yapıp doğrulamayı çalıştırırım.