`Kalem.adet()` değerlerini toplayan bir metot ekleyeceğim — adı kurala uygun şekilde `hesapla` ile başlayacak. Önce test dosyasına bakıyorum.

Test dosyası basit bir main tabanlı kontrol. Şimdi metodu ekliyorum:

Metot eklendi. Şimdi derleyip mevcut testleri çalıştırıyorum:

Testler geçti. Şimdi yeni metodun davranışını geçici bir yardımcı dosyayla kontrol ediyorum (turn sonunda sileceğim):

Yanlış komutu çalıştırdım (testi tekrar çalıştırdım) — şimdi geçici kontrol sınıfını doğru şekilde çalıştırıyorum:

Doğrulama başarılı. Şimdi geçici dosyaları ve derleme çıktısını temizliyorum:

Tamamlandı. `Siparis` sınıfına istenen metot eklendi:

```java
/** The total number of units ordered, summed over all lines. */
public int hesaplaToplamAdet() {
    int t = 0;
    for (Kalem k : kalemler) t += k.adet();
    return t;
}
```

- **Konum:** `src/siparis/Siparis.java`, `toplam()` metodunun hemen altında; adı kurala uygun şekilde `hesapla` ile başlıyor.
- **Davranış:** Boş siparişte `0`, `ekle(kalem, 2).ekle(defter, 1)` için `3`, `5+7` için `12` döndürüyor (geçici bir kontrol sınıfıyla doğruladım; o dosya ve `out/` derleme çıktısı temizlendi).
- **Mevcut testler:** `all tests passed` — 3 test de geçiyor.

Projede yalnızca istenen değişiklik kaldı.