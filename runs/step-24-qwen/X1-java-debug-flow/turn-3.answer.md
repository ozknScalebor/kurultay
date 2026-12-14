Önce README'ye hızlıca bakıp, sonra düzeltmeyi ve testleri ekliyorum.

Şimdi düzeltmeyi yapıp testleri ekliyorum. Ayrıca bu araştırmayla ilgili hafızadaki kaydı da kontrol ediyorum.

Düzeltme ve testler eklendi. Şimdi derleyip testleri çalıştırıyorum.

Tüm testler geçti. Hafızadaki kaydı da çözümle güncelliyorum.

Düzeltme tamamlandı, testler geçti. Özet:

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\siparis\Kalem.java`:** `tutar()` artık tam sayı bölmesi yerine **kuruş cinsinden (long)** hesaplıyor:

```java
long brutKurus = Math.round(urun.birimFiyat() * 100) * adet;
long netKurus = Math.round(brutKurus * (100 - indirimYuzde) / 100.0);
return netKurus / 100.0;
```

Bilerek sadece `indirimYuzde / 100.0` yazmadım: double ile hesaplanınca `59,70 × 0,85 = 50,745` değeri ikili kayan noktada tam temsil edilemiyor ve 50,74'e düşme riski var — senin beklediğin 50,75'i garantilemek için hesap kuruş bazında yapılıyor. Yan etki olarak özetteki satır tutarları ile toplam arasındaki kuruş uyuşmazlığı da çözüldü (her satır kuruşa yuvarlanıyor, toplam onların toplamı).

**2. Testler — `test\siparis\SiparisTest.java`:** Senin örneğin dahil 5 senaryo eklendi:

- Kitap 19,90 × 3, **%15 → 50,75** (müşteri şikayetinin birebir karşılığı)
- İndirimsiz 19,90 × 3 → 59,70 (regresyon koruması)
- Karma indirimli sipariş (%15 + %10) → 73,25
- %100 indirim → 0,00 ve %0 indirim → tam fiyat

## Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books with 15% discount
ok   three books without discount
ok   mixed discounted order
ok   full 100% discount
ok   zero discount
all tests passed
```

8/8 test geçti, çıkış kodu 0. Senin verdiğin örnek artık doğru hesaplanıyor: 19,90 × 3, %15 indirim → **50,75 TL**.