Kodu inceleyip olası nedeni bulacağım. Önce ilgili dosyaları okuyorum.

Test dosyasına da bakıp, kodu çalıştırarak hipotezimi doğrulayacağım.

Testlerde indirim senaryosu hiç test edilmemiş. Şimdi hipotezimi, proje klasörüne hiçbir şey yazmadan (/tmp altında) küçük bir denemeyle doğrulayayım.

Ana hata doğrulandı. İkincil bir şüphem daha var (satır bazlı ve toplam bazlı yuvarlama uyuşmazlığı) — onu da aynı temp kurulumda hızlıca doğrulayayım.

İkinci demo, birinci hata yüzünden istenen davranışı gösteremiyor (indirim zaten uygulanmıyor). Yuvarlama uyuşmazlığını saf aritmetikle ayrı bir temp denemede doğrulayayım.

Her iki sorun da doğrulandı. Geçici deneme dosyalarını temizleyip bulguları özetleyeceğim.

Proje hiç değiştirilmedi — denemeler /tmp altında yapıldı ve temizlendi. İşte bulgular:

## Asıl neden: indirim tamamen yok sayılıyor

`src/siparis/Kalem.java` içindeki `tutar()` metodunda tamsayı bölmesi hatası var:

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // indirimYuzde / 100 → TAMSAYI bölmesi!
}
```

`indirimYuzde` int olduğu için `indirimYuzde / 100` tamsayı bölmesi yapar ve **%1–99 arası her indirimde sonuç 0 çıkar**. Yani `(1 - 0) = 1` → indirim hiç uygulanmaz, müşteriye **indirimsiz tam tutar** gösterilir. Çalıştırarak doğruladım:

```
%15 indirimli 3 defter (19.99 TL) → beklenen 50.97 TL, özette: 59.97 TL
indirimYuzde/100 (int bölme) = 0
```

Yalnızca %0 ve %100 "doğru" çalışıyor (100/100 = 1 olduğu için) — bu da hatanın neden "bazen" hissi verdiğinin bir parçası. Düzeltme doğrultusu: `indirimYuzde / 100.0` (veya `(100 - indirimYuzde) / 100.0`).

## İkincil neden: satır ve toplam yuvarlaması uyuşmuyor

`Siparis.toplam()` yuvarlamayı **yalnızca en sonda bir kez** yaparken, `ozet()` her satırı `%.2f` ile **ayrı ayrı** yuvarlayıp basıyor. İndirim, tutarları kuruş altı basamağa taşır; o zaman bastığı satırları toplayan müşteri ile toplam satırı arasında 1 kuruşluk fark doğar. Doğrulanmış örnek (indirimin düzgün çalıştığı varsayımıyla): 13,50 TL × 3 adet, %75 indirim → satır tutarı 10,125 TL, ekranda **10,13**; üç satır → müşterinin topladığı **30,39**, ama `toplam()` **30,38** basıyor. Para `double` tutulduğu için ikili gösterim kaynaklı kuruş sapmaları da buna eklenir; kalıcı çözüm için satır bazlı yuarlama + `BigDecimal` düşünülmeli.

## Neden yakalanmadı?

`test/siparis/SiparisTest.java` **hiç indirim senaryosu içermiyor** (yalnızca indirimsiz iki durum + boş sipariş). Bu yüzden ana hata testlerden kaçmış.

**Özet:** Ana suçlu `Kalem.tutar()` içindeki `indirimYuzde / 100` tamsayı bölmesi — indirimler sessizce yok sayılıyor. Buna ek olarak, satır/toplam yuvarlama uyuşmazlığı kuruş farkı hataları yaratabilir. Siz onayladığınızda düzeltmeyi (ve eksik indirim testlerini) yapabilirim.