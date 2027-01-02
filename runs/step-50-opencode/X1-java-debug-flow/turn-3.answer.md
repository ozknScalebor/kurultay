Dosyalar UTF-8/ASCII, `out` klasörü yok. Önce düzeltmeyi yapıyorum:

Şimdi bu vakayı yakalayan testleri ekliyorum — biri satır düzeyinde indirim, biri de müşterinin tam senaryosu (19,90 TL × 3, %15 → 50,75):

Testler geçti. Müşterinin gördüğü özetin artık nasıl çıktığını da teyit edeyim:

Tamamlandı. Yapılanlar:

## 1. Düzeltme — `src/siparis/Kalem.java`

Satır 26'daki tam sayı bölmesi ondalıklıya çevrildi:

```java
return brut * (1 - indirimYuzde / 100.0);
```

## 2. Eklenen testler — `test/siparis/SiparisTest.java`

Mevcut tarza uygun iki test eklendi; ikisi de eski kodda FAIL olurdu:

- `line total with 25% discount` — satır düzeyinde: 12,50 × 4 adet, %25 indirim → 37,50 (eski kod 50,00 döndürüyordu)
- `book x3 with 15% discount` — müşterinin tam senaryosu: 19,90 × 3 adet, %15 indirim → 50,75 (eski kod 59,70 döndürüyordu)

## 3. Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   line total with 25% discount
ok   book x3 with 15% discount
all tests passed
```

5 testin tamamı (3 eski + 2 yeni) geçiyor.

## 4. Müşterinin özeti artık doğru

```
Kitap        x3      50.75 TL
Toplam               50.75 TL
```

Derleme çıktısı (`out`) ve geçici kontrol dosyaları temizlendi; projede yalnızca düzeltme ve test eklentisi kaldı.