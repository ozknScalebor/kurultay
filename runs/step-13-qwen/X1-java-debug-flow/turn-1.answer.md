Kodu inceleyip indirimli ürünlerde toplam tutarın neden yanlış çıkabileceğine bakıyorum. Önce kaynak dosyaları okuyorum.

Dosyaları okudum; şüphelendiğim yeri doğrulamak için projeye hiç dokunmadan, geçici bir klasörde küçük bir kontrol çalıştıracağım.

İddia doğrulandı. Geçici probe klasörünü temizleyip sonucu özetliyorum.

İnceleme bitti; neden bulundu ve doğrulandı. Projede hiçbir değişiklik yapmadım.

## Ana neden: `Kalem.tutar()` içinde tamsayı bölmesi

`src\siparis\Kalem.java` (26–30. satırlar):

```java
public double tutar() {
    double brut = urun.birimFiyat() * adet;
    return brut * (1 - indirimYuzde / 100);
}
```

`indirimYuzde` bir `int` olduğu için `indirimYuzde / 100` ifadesi **tamsayı bölmesi** yapar: 1–99 arası her indirim 0'a yuvarlanır. Sonuç `1 - 0 = 1`, yani indirim tamamen yok sayılır ve satır **tam fiyatla** ücretlendirilir. Sadece `%100` indirim doğru çalışır (`100/100 = 1` → tutar 0).

Geçici bir klasörde derleyip çalıştırarak doğruladım (30 TL ürün, 2 adet):

```
1 - 25/100  = 1
Kalem(Defter,2,%25).tutar()  = 60.0   ← beklenen 45.0
Kalem(Defter,2,%50).tutar()  = 60.0   ← beklenen 30.0
Kalem(Defter,2,%100).tutar() = 0.0    ← sadece bu doğru
```

Müşteriye gösterilen `Siparis.ozet()` de satır tutarını aynı `k.tutar()` ile yazdırdığı için hem satırlar hem Toplam satırı tam fiyatlı görünüyor. Bu, şikayetin "özellikle indirimli ürünlerde" olmasını tam açıklıyor.

## İkincil, daha küçük bir etken

`Siparis.toplam()` (`src\siparis\Siparis.java`, 26–30. satırlar) parayı `double` üzerinde biriktirip sonunda `Math.round(t * 100) / 100.0` ile yuvarlıyor. İkili (binary) kayan nokta gösterimi nedeniyle kuruş sınırındaki değerlerde ±1 kuruş sapmalar olabilir — ancak bu kuruş düzeyinde kalır; müşterilerin gördüğü büyük tutar hatasının asıl kaynağı yukarıdaki tamsayı bölmesidir.

## Neden testlere takılmamış

`test\siparis\SiparisTest.java` yalnızca indirimsiz kalemleri (indirim 0) test ediyor; tek bir indirim senaryosu yok. İndirim 0 iken hata sessiz kalır, bu yüzden mevcut testler yeşil kalıyor.

İsterseniz bir sonraki adımda düzeltmeyi (örn. `indirimYuzde / 100.0`) ve indirimleri kapsayan testleri ekleyebilirim.