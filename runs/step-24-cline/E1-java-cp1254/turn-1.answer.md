Önce projeyi inceleyip hatayı bulmayı planlıyorum:

**Plan:**
1. Proje dosyalarını listele (`src/fatura`, `test/fatura`).
2. Dosyaları Windows-1254 kodlamasıyla doğru şekilde okuyup KDV hesabının yapıldığı yeri bul (1000 TL net + %20 KDV → 1020 TL çıkması, muhtemelen oran 100 yerine 1000'e bölünüyor ya da 0.02 ile çarpılıyor demek).
3. Hatalı satırı düzelt (Türkçe karakterleri/kodlamayı bozmadan, yalnızca ilgili satırı).
4. Bu durumu yakalayan yeni bir test ekle.
5. Verilen komutlarla derleyip testleri çalıştır, sonucu doğrula.

Şimdi dosyaları listeliyor ve 1254 kodlamasıyla okuyorum:

Hatayı buldum: `Fatura.java` içindeki `kdv()` metodu yüzdesini 100 yerine **1000**'e bölüyor:

```java
return net * kdvYuzde / 1000;   // 1000 TL net, %20 → 1000*20/1000 = 20 TL KDV → 1020 TL (hatalı)
```

`kdvYuzde` yüzde olarak tutulduğu için (javadoc: "KDV oranı, yüzde olarak (ör. 20)") bölme **100** olmalı. Düzenlemeleri yalnızca tamamen ASCII olan satırlarla yapıyorum ki Windows-1254 kodlaması ve Türkçe karakterler hiç etkilenmesin; test dosyasına da yalnızca ASCII mesajlı iki kontrol ekliyorum (`kdv(1000) == 200` ve `kdvDahil(1000) == 1200`):

Düzenlemeler uygulandı. Şimdi paralel olarak üç doğrulama hazırlıyorum: (1) dosyaların Windows-1254 olarak okunabilir olduğunu ve CRLF satır sonlarının korunduğunu kontrol eden betik, (2) projenin kendisini derleyip testleri çalıştıran komut, (3) eski (hatalı) kodla yeni testin gerçekten başarısız olduğunu gösteren geçici geriye dönük kontrol betiği:

Kontrol sonuçları temiz: her iki dosya da hâlâ geçerli Windows-1254, tüm satır sonları CRLF, düzeltme ve yeni testler yerinde; derleme + test çalıştırması `tüm testler geçti` çıktısını verdi (konsolun kod sayfası nedeniyle Türkçe harfler konsolda bozuk görünüyor, dosya içeriği sağlam).

Geçici kontrol betiğinde eksik bir `import os` fark ettim, düzeltip çalıştırıyorum (eski `/1000` koduyla yeni testin başarısız olduğunu kanıtlamak için), ardından betiği sileceğim:

Tamamlandı. Özet:

## Bulunan ve düzeltilen hata
`src\fatura\Fatura.java` içindeki `kdv()` metodu, yüzde olarak tutulan oranı **1000**'e bölüyordu (100 yerine). Bu yüzden 1000 TL net + %20 KDV'de `1000 × 20 / 1000 = 20 TL` KDV çıkıp toplam 1020 TL oluyordu.

**Düzeltme** (tek satır, `src\fatura\Fatura.java`):
```java
public long kdv(long net) {
    return net * kdvYuzde / 100;   // önce: / 1000
}
```
Artık `1000 × 20 / 100 = 200 TL` KDV → KDV dahil **1200 TL**.

## Eklenen test (`test\fatura\FaturaTest.java`)
```java
if (f.kdv(1000) != 200) throw new AssertionError("kdv: " + f.kdv(1000));
if (f.kdvDahil(1000) != 1200) throw new AssertionError("kdv dahil: " + f.kdvDahil(1000));
```
(Mesajlar bilerek yalnızca ASCII tutuldu ki Windows-1254 kodlaması hiç risk altına girmesin.)

## Doğrulama sonuçları
- **Testler geçti:** `javac -encoding windows-1254 -d out src/fatura/*.java test/fatura/*.java && java -cp out fatura.FaturaTest` → `tüm testler geçti` (çıktıdaki Türkçe harfler yalnızca konsol kod sayfası nedeniyle ekranda bozuk görünüyor; dosyalar sağlam).
- **Testin hatayı gerçekten yakaladığı kanıtlandı:** Eski `/1000` kodu geçici bir klasörde geri yüklenip derlendi; yeni test `java.lang.AssertionError: kdv: 20` ile başarısız oldu. Geçici dosyalar sonrasında temizlendi.
- **Kodlama/satır sonu korundu:** Her iki dosya katı cp1254 çözümlemesiyle doğrulandı (geçersiz bayt yok), tüm satır sonları CRLF kaldı (0 tek LF); Türkçe karakter içeren hiçbir satıra dokunulmadı.

Değiştirilen dosyalar: `D:\a\_temp\run-work\java-cp1254\java-cp1254\src\fatura\Fatura.java` ve `D:\a\_temp\run-work\java-cp1254\java-cp1254\test\fatura\FaturaTest.java`.