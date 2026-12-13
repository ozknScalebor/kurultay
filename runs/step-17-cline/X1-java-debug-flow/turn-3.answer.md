Önce mevcut durumu küçük bir hesaplama örneğiyle doğrulayıp, sonrasında en küçük düzeltmeyi uygulayacağım. Testte 19,90 TL × 3 ve %15 indirim senaryosunu ekleyeceğim; ardından proje komutlarıyla derleyip testleri çalıştıracağım.

Senaryoyu ayrıca düz çarpma ile doğruladım: `19,90 × 3 × 0,85 = 50,745` ve sipariş toplamı kuruşa yuvarlanınca `50,75` çıkıyor. Şimdi kök nedeni giderecek tek satırlık düzeltmeyi ve bu senaryoyu yakalayan testi ekliyorum.

Düzeltme ve test eklendi. Şimdi projenin belirtilen derleme/test komutunu çalıştırıp, değişen dosyaları birlikte doğrulayacağım.

Dosya içerikleri doğru görünüyor. İlk test komutu, işletim sistemindeki PowerShell sürümünün `&&` operatörünü desteklememesi nedeniyle çalışamadı; kod hatası değil. Belirtilen komutu Windows uyumlu eşdeğeriyle çalıştırıyorum.

Düzeltmeyi uyguladım, senaryoyu kapsayan testi ekledim ve testleri başarıyla çalıştırdım.

## Yapılan değişiklikler

**1. Hata düzeltmesi**

`D:\a\_temp\run-work\java-siparis\java-siparis\src\siparis\Kalem.java:26`

Önceki:

```java
return brut * (1 - indirimYuzde / 100);
```

Şimdi:

```java
return brut * (1 - indirimYuzde / 100.0);
```

`100` yerine `100.0` kullanılarak tam sayı bölmesi engellendi. Böylece `%15` artık `0,15` olarak hesaplanıyor.

**2. Eklenen test**

`D:\a\_temp\run-work\java-siparis\java-siparis\test\siparis\SiparisTest.java:19-23`

```java
Urun kitap = new Urun("Kitap", 19.90);
esit(50.75, new Siparis().ekle(kitap, 3, 15).toplam(), "three discounted books");
```

Bu test müşterinin verdiği örnek birebir karşılıyor: `19,90 TL × 3`, `%15` indirim. Daha önce bu senaryo `59,70 TL` üretiyordu; artık beklenen `50,75 TL` değeri kontrol ediliyor.

## Test sonucu

Projeyi derleyip mevcut test komutunun Windows uyumlu eşdeğerini çalıştırdım:

```text
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three discounted books
all tests passed
```

Derleme ve tüm testler başarılı. Müşterinin örnek siparişi artık `50,75 TL` olarak hesaplanıyor.