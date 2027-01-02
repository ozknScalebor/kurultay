`Kalem` sınıfına kurala uygun (`hesapla` ile başlayan) bir metot ekleyeceğim. Önce sınıfın güncel haline ve test dosyasına bakıyorum:

`Kalem.tutar()` indirimli tutarı döndürüyor; kullanıcının tanımı gereği indirim tutarı = indirimsiz tutar (`birimFiyat × adet`) − `tutar()`. Metot adı kurala uygun şekilde `hesapla` ile başlayacak:

Metot eklendi. Şimdi derleyip mevcut testleri çalıştırıyorum:

Testler geçti. Yeni metodun davranışını, proje dışında geçici bir kontrol sınıfıyla doğruluyorum:

Beklendiği gibi. Şimdi geçici dosyayı ve `out/` derleme çıktısını temizliyorum:

Tamamlandı. `Kalem` sınıfına istenen metot eklendi:

```java
/** The discount amount of the line: the undiscounted amount minus the discounted amount, in lira. */
public double hesaplaIndirimTutari() {
    return urun.birimFiyat() * adet - tutar();
}
```

- **Konum:** `src/siparis/Kalem.java`, `tutar()` metodunun hemen altında; adı kurala uygun şekilde `hesapla` ile başlıyor.
- **Tanım:** Tam istediğiniz gibi **indirimsiz tutar (`birimFiyat × adet`) − indirimli tutar (`tutar()`)** olarak hesaplıyor; `tutar()`'ı yeniden kullanığı için ikisi her zaman tutarlı kalır (`tutar()` ileride düzeltilirse bu metot da otomatik doğru değeri verir).

## Doğrulama (geçici kontrol sınıfıyla; silindi)

| Satır | Sonuç |
|---|---|
| 12,50 TL × 2, **%0** indirim | `0.0` ✓ |
| 12,50 TL × 2, **%10** indirim | `0.0` ⚠ |
| 12,50 TL × 2, **%100** indirim | `25.0` ✓ |

## ⚠ Dikkat: %10 satırı neden 0,00 TL?

Bunun sebebi ilk mesajda belirttiğim `tutar()`'daki tamsayı bölmesi: `indirimYuzde / 100` ifadesi `int / int` olduğu için `10 / 100 = 0` çıkar, `tutar()` indirimsiz tutara eşit kalıyor; fark da doğal olarak `0` oluyor. Yani metot şu an **yalnızca %100 indirimde** gerçek indirim tutarını gösteriyor. Hiçbir şeyi sizin isteğiniz dışında değiştirmedim; isterseniz:

1. `tutar()` içindeki bölmeyi `indirimYuzde / 100.0` yapabilirim (mevcut bir metodu düzeltme olur; bu durumda `hesaplaIndirimTutari()` da otomatik olarak gerçek tutarı verir — örneğin %10 satırı için `2.50`), **veya**
2. Bu metodu doğrudan `birimFiyat() * adet * indirimYuzde / 100.0` hesaplayacak şekilde değiştirebilirim (ama o zaman `tutar()` hâlâ indirim uygulamadığı için ikisi birbiriyle tutarsız olur).

**Mevcut testler:** 3 testin tamamı geçti (`all tests passed`). Geçici kontrol dosyası ve `out/` derleme çıktısı silindi; projede yalnızca istenen değişiklik var.