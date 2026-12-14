Kod çok küçük bir proje; üç dosyanın tamamını okudum. Şimdi tespit ettiğim şüpheli noktayı somut olarak doğrulamak için mevcut testleri çalıştırıp küçük bir kanıt denemesi hazırlayacağım (projeye dokunmadan, temp klasöründe).

Mevcut testler geçiyor — çünkü testlerde indirim hiç yok. Şimdi indirimli kalem davranışını kanıtlayan küçük bir deneme yazıp çalıştırıyorum:

Ana hata kanıtlandı. "Bazen" ifadesine karşılık gelebilecek ikinci bir olası nedeni (kuruş yuvarlama uyumsuzluğu) de hızlıca doğrulayayım:

Kodu inceledim ve iki ayrı hata tespit ettim — ikisini de küçük bir deneme programıyla kanıtladım (proje kaynak koduna dokunmadım). İşte bulgular:

## 1. Asıl hata: İndirim tamamen yok sayılıyor — `Kalem.java`, `tutar()` metodu

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // ← sorun burada
}
```

`indirimYuzde` bir `int` ve `100` de `int` olduğu için **`indirimYuzde / 100` tam sayı bölmesi** yapılır. Java'da `20 / 100 = 0`, `50 / 100 = 0` olur. Yani:

- **%1–99 arasındaki hiçbir indirim uygulanmaz** — müşteri tam fiyatı görür.
- Sadece **%100 indirim** doğru çalışır (100/100 = 1 → tutar 0,00 TL).

Kanıt (49,90 TL'lik ürün):

```
%20 indirim: beklenen 39.92, gelen 49.90
%50 indirim: beklenen 24.95, gelen 49.90
%100 indirim: beklenen 0.00, gelen 0.00   ← sadece bu doğru
```

Müşterilerin "özellikle indirimli ürünlerde yanlış" demesinin birinci nedeni bu. Mevcut testlerin geçmesi bunu açıklıyor: `SiparisTest` içinde **hiç indirim testi yok**, dolayısıyla bu hata fark edilmemiş.

## 2. İkincil hata: Satır toplamları ile genel toplam bazen 1 kuruş farklı — `Siparis.java`

`ozet()` içinde her satır kendi ham `double` değerinden ayrı ayrı iki haneye yuvarlanarak yazdırılıyor; ama `toplam()` ham (yuvarlanmamış) değerleri toplayıp **en sonda bir kez** yuvarlıyor. İki yaklaşım uyuşmayabiliyor:

```
A  x1   4.98 TL
B  x1   4.98 TL     ← satırların görünen toplamı 9.96
Toplam  9.95 TL     ← sistem 9.95 gösteriyor
```

Bu da müşteride "toplam bazen yanlış" izlenimi yaratan klasik kuruş kayması.

## Özet ve (henüz uygulamadığım) çözüm önerileri

1. **Zorunlu düzeltme:** `Kalem.tutar()` içinde bölme `indirimYuzde / 100.0` olmalı. Daha sağlamı, parayı kuruş cinsinden `long` ile (örn. `Math.round(brut * (100 - indirimYuzde))`) hesaplamak veya `BigDecimal` kullanmak.
2. **Tutarlılık düzeltmesi:** Özetin kendi kendine tutması için satır tutarlarını önce kuruşa yuvarlayıp, toplamı **yuvarlanmış satırların toplamından** hesaplamak.
3. **Test:** %1–99 arası indirimler için `SiparisTest`'e test eklenmeli (bug'ın sızma sebebi test eksikliği).

Söylemeniz yeterli, kod değişikliklerini uygulamaya geçebilirim.