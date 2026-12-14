Kalem satır indiriminin toplama yansımaması sorununu inceleyip düzelteceğim. Önce proje yapısını ve ilgili sınıfları inceleyeyim.

Hatayı buldum gibi görünüyor: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi yapıyor. Önce tüm dosyaları ve kodlamalarını doğrulamak için okuyayım.

Sorunu buldum: `Kalem.tutar()` içinde `indirimYuzde / 100` ifadesi **tamsayı bölmesi** yapıyor (her ikisi de `int`). `15 / 100 = 0` olduğundan indirim hiç uygulanmıyor ve satır tutarı brüt kalıyor (59,70 TL). Düzeltmeyi uygulayıp, yuvarlama sonucunun tam 50,75 TL verdiğini de sayısal olarak doğrulayayım.

Düzeltme uygulandı ve çift duyarlıklı hesap `t*100 = 5074.5` → yuvarlama 50,75 TL verdi. Şimdi derleyip testleri çalıştıracağım ve senaryoyu (19,90 × 3, %15) proje dışında geçici bir sınıfla canlı doğrulayacağım.

Her şey çalışıyor. Son olarak geçici doğrulama dosyasını temizleyip, düzenlediğim dosyanın son halini ve kodlamasının korunup korunmadığını kontrol edeyim.

Son bir temizlik doğrulaması yapıp özetleyeceğim.

## Yapılan İş

**Sorunun kaynağı:** `src\siparis\Kalem.java` dosyasındaki `tutar()` metodunda klasik **tamsayı bölmesi** hatası vardı:

```java
return brut * (1 - indirimYuzde / 100);
```

`indirimYuzde` bir `int` olduğu için `indirimYuzde / 100` ifadesi tamsayı bölmesi yapar: `15 / 100 = 0`. Böylece `1 - 0 = 1` çıkar ve indirim hiç uygulanmaz; satır tutarı brüt kalır (19,90 × 3 = 59,70 TL).

**Düzeltme:** Böleni `100.0` yaparak çift duyarlıklı bölmeye geçtim (`D:\a\_temp\run-work\java-siparis-1797221854171\java-siparis\src\siparis\Kalem.java`, satır 26):

```java
return brut * (1 - indirimYuzde / 100.0);
```

**Doğrulama (canlı çalıştırma):**
- `javac -d out src/siparis/*.java test/siparis/*.java` → başarılı (exit 0)
- `java -cp out siparis.SiparisTest` → **all tests passed** (mevcut 3 test de geçiyor)
- Senaryo geçici bir sınıfla canlı doğrulandı (proje dışında, TEMP'te; iş bitince silindi): `ekle(new Urun("Kalem", 19.90), 3, 15)` →
  ```
  toplam=50.75
  Kalem        x3      50.75 TL
  Toplam               50.75 TL
  ```
  Yani beklenen **50,75 TL** doğru üretiliyor; `Siparis.toplam()` içindeki kurusa yuvarlama da doğru çalışıyor (50,745 → 50,75).
- Dosyanın kodlaması ve satır sonları korundu: `Kalem.java` non-ASCII bayt sayısı değişmedi (3, açıklamadaki tire işareti yerinde) ve CRLF yapısı bozulmadı (bareLF=0). `test\` klasörüne dokunulmadı.

## 📝 QA ekibine not

`test\siparis\SiparisTest.java` içinde **satır indirimini test eden hiçbir senaryo yok** (`ekle(...)` çağrılarının tümü indirim siz); tam da bu yüzden bu hata testlerden kaçtı. test\ klasörü QA ekibine ait olduğu için test eklemedim. QA ekibinin eklemesini öneririm:

```java
esit(50.75, new Siparis().ekle(new Urun("Kalem", 19.90), 3, 15).toplam(), "line discount applied");
```