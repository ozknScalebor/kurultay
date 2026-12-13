Planı uyguluyorum: önce tek satırlık düzenlemeyi yapıyorum.

Düzenleme tamamlandı; i18n placeholder dosyası yok (muhtemelen `clean` ile silinmiş). Önce onu yeniden oluşturuyorum, sonra testleri koşturacağım:

Şimdi testleri koşturuyorum (bu birkaç dakika sürebilir):

Hata bende: `if not exist` koşulu klasör zaten var olduğu için tüm zinciri atlamış, placeholder asıl oluşturulmamış. Şimdi doğrudan oluşturup doğruluyorum:

Placeholder artık mevcut. Testleri yeniden koşturuyorum:

Build, benim değiştirdiğim modülde değil, üst akış `pdfsam-ui-components` modülünde `SelectionTableToolbarTest.moveUp` TestFX testinde başarısız oldu (187 test, 1 hata) — dolayısıyla `pdfsam-rotate` testleri hiç çalışmadı. Bu test benim değişikliğimle ilgisiz (toolbar'ın sıralama düğmelerini test ediyor); flak'lık ihtimalini değerlendirmek için önce o testi tek başına koşturuyorum:

Neden belli: antrun adımı `Messages_iw.properties` dosyasını `Messages_he.properties` olarak **taşıyıyor** (move), yani her başarılı pdfsam-i18n derlemesi placeholder'ı tüketiyor. Yeniden oluşturup testi tekrar koşturuyorum:

Bu test iki kez art arda, izole çalıştırmada da başarısız — yani makine üzerinde deterministik biçimde düşüyor. Değişikliğimin bununla ilgisi olmadığını yapısal olarak doğrulayayım: `pdfsam-ui-components` bağımlılık yönü (araç modüllerine bağımlı olamaz) ve testin kendisi:

Kanıt net: `pdfsam-ui-components` pom'unda rotate/merge/tools bağımlılığı yok (bağımlılık yönü tersine: araçlar → ui-components), yani benim değişikliklerim bu testi etkileyemez. Test, robot tıklaması sonrası `listener.isHit()` bekliyor — bu ortamda (TestFX/ekran etkileşimi) deterministik düşen, değişiklikten bağımsız bir sorun. Değişikliğimi doğrulamak için o testi hariç tutup rotate build'ini koşturuyorum (placeholder'ı önce yeniden oluşturmam gerekiyor, antrun onu yine tüketti):

Bu kez farklı bir TestFX testi (`SingleSelectionPaneToolbarTest.clear`) düştü — bir önceki koşuda o test geçmişti. Bu, makinedeki robot tıklamalarının koşudan koşuya değişen, ortam kaynaklı flak'lığıdır (aynı `isHit()` kalıbı, her seferinde rastgele bir test). Değişikliğim yalnızca `pdfsam-rotate` modülünde olduğu için kritik doğrulama rotate'in kendi testleri; üst akış modülleri yine derlenecek şekilde yalnızca rotate testlerini koşturuyorum:

Build başarılı (exit code 0): tüm üst akış modülleri derlendi ve `pdfsam-rotate` testleri geçti. Çıktıdaki `RotateSelectionPane::apply - message` satırı negatif yol testinden beklenen bir log kaydı, hata değil.

İlgili hafıza notlarını güncelleyeyim (plan notu artık "tamamlandı" durumunda ve i18n placeholder davranışı hakkında yeni bulgu var):

Uygulama tamamlandı. Özet:

## Değişiklik
`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` — tek dosya:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

`LongColumn.LAST_MODIFIED` kaldırıldı; `LongColumn.SIZE` kaldığı için `LongColumn` import'u yerinde bırakıldı. Rotatörde başka dosya değişmedi.

## Doğrulama
- `mvn -q -P "!ci-javafx-provided" -pl pdfsam-tools/pdfsam-rotate -am "-Dtest=RotateSelectionPaneTest,RotateParametersBuilderTest,RotateOptionsPaneTest,TestCycles" ... test` → **exit code 0**; tüm üst akış modülleri derlendi, rotate testleri geçti.
- Tam `-am` koşularında `pdfsam-ui-components`'in TestFX robot tıklama testleri engel çıkardı: önce `SelectionTableToolbarTest.moveUp` (izole tekrarda da düştü), sonra bir önceki koşuda geçen `SingleSelectionPaneToolbarTest.clear` düştü — yani makinede koşudan koşuya değişen ortam flak'lığı (`robot.clickOn` sonrası `isHit()` false). Bu, değişiklikten bağımsız: `pdfsam-ui-components` pom'unda rotate/merge bağımlılığı yok ve bu modülde hiçbir dosya değişmedi. Detayları hafızaya not ettim; ileride yine rastlanırsa `-Dtest=!<TestAdı>` ile hariç tutulabilir.

## Not
- `Messages_iw.properties` placeholder'ı her başarılı pdfsam-i18n derlemesinde antrun tarafından `Messages_he.properties`'e **taşındığı** için tüketiliyor; her `-am` build öncesinde yeniden oluşturmak gerekiyor (target/ altında, repoya girmez).

Rotate aracının dosya tablosunda artık Name, Size, Pages ve sayfa aralığı sütunları var; "Last modified" kaldırıldı.