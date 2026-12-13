Kodu inceleyip toplam tutar hesabındaki hatanın olası nedenini araştıracağım. Önce kaynak dosyaları okuyorum.

Kod okundu. Şimdiden güçlü bir şüphelim var: `Kalem.tutar()` içindeki tamsayı bölmesi. Bunu doğrulamak için kodu çalıştırıp küçük bir demo yapacağım (kaynak kodda değişiklik yok, derleme çıktısı geçici klasöre gidiyor).

Derleme başarılı. Şimdi indirim davranışını gösteren küçük bir demo çalıştırıyorum.

Hata doğrulandı. Geçici demo dosyalarını temizleyip sonucu özetliyorum.

Nedeni buldum ve çalıştırarak doğruladım. Kaynak kodda hiçbir değişiklik yapmadım.

## Asıl neden: tamsayı bölmesi — `src\siparis\Kalem.java`, `tutar()` metodu

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);   // ← sorun burada
}
```

`indirimYuzde` bir `int`, `100` de `int` olduğu için `indirimYuzde / 100` **tamsayı bölmesi** yapar ve 0–99 arasındaki her indirimde sonuç `0` olur. Yani `(1 - 0) = 1` → müşteriye **indirimsiz tam fiyat** yansıyor. Yalnızca `%100` indirimde (`100/100 = 1`) sonuç doğru çıkar. "Bazen yanlış" hissi de bu yüzden: tüm siparişler değil, yalnızca indirimli kalem içeren siparişler yanlış — ve hep **fazla** tahsil ediliyor.

Çalıştırarak kanıtladığım davranış (2 adet × 12,50 TL):

| İndirim | Beklenen | Hesaplanan |
|---|---|---|
| %20 | 20,00 TL | **25,00 TL** |
| %99 | 0,25 TL | **25,00 TL** |
| %100 | 0,00 TL | 0,00 TL ✓ |

## İkincil olası neden: özetteki yuvarlama uyumsuzluğu — `Siparis.java`, `ozet()` / `toplam()`

`ozet()` her kalem tutarını `%8.2f` ile **satır bazında** yuvarlarken, `toplam()` yuvarlanmamış değerleri toplayıp en sonda **bir kez** yuvarlıyor. İndirimli satırda kuruş altı kesir oluşursa müşterinin ekranda gördüğü satırlar toplanan toplamla uyuşmaz. Örnek: 3 × 12,50 TL %15 indirim = 31,875 → satır **31,88** görünür; iki böyle satırda toplam 63,75 görünür ama müşteri 31,88 + 31,88 = **63,76** bekler. (Bu etki şu an asıl hatanın gölgesinde kalıyor; asıl hata düzeltildikten sonra da görünebilir.)

## Neden testlerden kaçmış

`test\siparis\SiparisTest.java` hiçbir **indirimli** senaryoyu kapsamıyor — sadece indirimsiz siparişler test edilmiş. Düzeltme yapılırken %20, %99 gibi ara indirim oranları için de test eklenmesi yerinde olur.

Uzun vadeli not: para hesapları `double` üzerinde yapılıyor (`Urun.birimFiyat`, `Math.round` ile tek yuvarlama); kuruş hatalarına karşı kalıcı çözüm genellikle `BigDecimal` ya da kuruş cinsinden `long` tutmaktır.

İsterseniz bir sonraki adımda düzeltmeyi (örn. `indirimYuzde / 100.0`) ve indirim testlerini uygulayabilirim.