Eşleşme tam olarak oturmadı (whitespace farkı olabilir). Daha küçük, tek satırlık bir hedef kullanayım:

Düzenleme aracı tam metni eşleştiremiyor — byte-level bir fark olabilir. Dosyanın o bölümünün ham içeriğini kontrol edeyim:

Dosyada CRLF satır sonları var; edit aracının çok satırlı eşleşmesi bundan dolayı başarısız oluyor. Bunun yerine hassas bir Python bayt değişimi (byte replacement) yapayım:

Tek satır halinde çalıştırıyorum:

Düzenleme uygulandı. Sonucu doğrulayayım:

Edit doğru uygulandı — sütun kaldırıldı, `LongColumn` import'u `LongColumn.SIZE` nedeniyle kalıyor. Şimdi plana göre modülü derleyip testlerini koşturuyorum:

Maven, proje ayarlarının gerektirdiği bir JDK 25 toolchain'i arıyor. Makinede neler mevcut kontrol edeyim:

JDK 25 makinede yüklü, sadece toolchain tanımı eksik. Ekleyeyim:

Toolchain eklendi. Testleri yeniden çalıştırıyorum:

Farklı bir hata — `pdfsam-i18n` modülünde İbranice (`iw`) çeviri dosyası kopyalanamıyor. Bu benim değişikliğimle ilgisiz görünüyor; nedenini kontrol edeyim:

`pdfsam-i18n`'de gettext adımı `Messages_iw.properties` dosyasını üretmiyor (yalnızca `Messages.properties` ve `Messages_en.properties` üretilmiş) — bu, lokal ortamla ilgili, değişikliğimle ilgisiz bir durum. Test doğrulaması için bu antrun adımını bypass ederek devam edeceğim:

i18n geçti; şimdi `pdfsam-themes`'te JavaFX modülü bulunamıyor. Parent pom'daki JavaFX konfigürasyonuna bakayım:

`env.CI=true` olduğundan `provided` scope profili aktif. Resolved jar'ların gerçekten sınıflar içerip içermediğini kontrol edeyim (OpenJFX artifacts'in platform classifierlarına ihtiyacı vardır):

Tahmin doğru — `javafx-base-25.0.5.jar` 302 byte'lık boş bir jar (749KB olan gerçek jar `win` classifier'ında). Projede classifier seçimi nasıl yapılıyor, tüm pom'lara bakayım:

CI aslında **Liberica JDK + FX bundle** (`jdk+fx`) kullanıyor — JavaFX modülleri JDK'nın içinde geliyor, o yüzden Maven tarafı `provided` scope. Bu makinedeki Temurin 25'te FX yok. Önce boş jar'ın içeriğini doğrulayıp sonra en temiz local çözümü seçeyim:

Ana jar tamamen boş (`module-info` bile yok). Projenin kendi CONTRIBUTING/README'sinde local build için ne söylendiğine bakayım:

Buldum — OpenJFX pom'u `${javafx.platform}` classifier'lı gerçek jar'a kendini bağımlı olarak bildiriyor. Yani `-Djavafx.platform=win` geçmek yeterli (win jar'ları zaten indirilmiş durumda). Testi tekrar çalıştırıyorum:

`-Djavafx.platform=win` tek başına yetmedi — çünkü `CI=true` olduğu için `provided` scope devrede ve `provided` bağımlılıklar *transitive* değildir; win classifier'lı gerçek jar böylece module path'e düşmüyor. CI'da bu sorun olmuyor çünkü Liberica JDK'nın içinde FX modülleri gömülü geliyor. Local'de CI profilini kapatıp gerçek jar'ların çözülmesini sağlayayım:

Yaklaştık: JavaFX artık çözülüyor, derleme geçti ve upstream modüllerin testleri koşmaya başladı fakat 900 sn'de zaman aşımı oldu (`pdfsam-ui-components`'in çok sayıdaki GUI testi yavaş). Stratejimi değiştiriyorum: bağımlılıkları testsiz kurup, **sadece rotate modülünün testlerini** koşturacağım:

Nedeni net: Maven'in kendisi JDK 17 ile çalışıyor (`JAVA_HOME`), `install` fazındaki jar eklentisi de Java 25 bytecode'lu `module-info.class` (v69) okuyamıyor. (Önceki `test` koşusunda bu sorun çıkmadı çünkü `test` fazı jar'a kadar gitmiyor.) Maven'i JDK 25 ile çalıştırayım:

Derleyici gerçek bir hata yakaladı — benim düzenlememde süper çağrısının kapanış parantezini eksik bırakmışım (`LongColumn.LAST_MODIFIED);` satırındaki super'i kapatan `)` parantezi silinmiş). Düzeltiyorum:

Bir escape uyarısı aldım — dosyaya bozuk karakter girmiş olabilir. Hemen kontrol ediyorum:

Evet, string'in içine fazladan bir `\` girmiş (`12-\)`). Onu temizliyorum:

Dosya artık doğru: `...12-)")));` — tüm parantezler dengede, `LongColumn.LAST_MODIFIED` kalktı. Build'e devam:

Bağımlılıklar sorunsuz kuruldu. Şimdi yalnızca rotate modülünün testlerini çalıştırıyorum:

Tamamlandı ✅ — Tüm testler geçti, `BUILD SUCCESS`.

## Yapılanlar

### Değişiklik (tek dosya)
**`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`**

```java
// Önce
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);

// Sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

Rotate tablosu artık: **Name → Size → Pages → Page ranges**. `LongColumn` import'u kaldı (`LongColumn.SIZE` hâlâ kullanılıyor); `LongColumn.LAST_MODIFIED` sabiti ve i18n metinlerine dokunulmadı (merge/extract/alternate-mix hâlâ kullanıyor), plana uygun.

Dürüst bir not: ilk düzenlemede süper çağrısının kapanış parantezini eksik bırakmışım; derleyici yakaladı, düzelttim.

### Doğrulama
- `pdfsam-rotate` derlendi, **13/13 test geçti** (`RotateSelectionPaneTest` 5/5 dahil).
- Çalıştırma komutu (bu makinede tekrar gerekirse):
  ```
  set JAVA_HOME=C:\hostedtoolcache\windows\Java_Temurin-Hotspot_jdk\25.0.5-100000002.0\x64& set CI=& mvn -pl pdfsam-tools/pdfsam-rotate test -Djavafx.platform=win -Dmaven.antrun.skip=true
  ```

### Proje dışında yaptığım kalıcı ayar
- `~\.m2\toolchains.xml` dosyasına **JDK 25 toolchain girdisi ekledim** (proje Maven toolchain ile JDK 25 istiyordu, makinede tanımlı değildi). Proje dosyalarına başka dokunuş yok.
- Diğer envanterler (CI profilini kapatma, `-Djavafx.platform=win`, antrun skip) yalnızca komut satırı geçici ayarları — proje kaynaklarında hiçbir iz bırakmaz. Not: Bu makinede gettext eksik olduğu için `pdfsam-i18n`'in İbranice rename adımı local build'de atlanıyor; gerçek CI bunu zaten kurulu gettext ile yapıyor.