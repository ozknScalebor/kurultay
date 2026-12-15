Önce mevcut dosyaları inceleyeyim.

Proje basit bir istatistik yardımcıları modülü. Önce mevcut testlerin durumunu görmek için çalıştırayım.

Mevcut testlerde benden önce var olan bir hata var: `test.js:6` `average([])` için `0` bekliyor ama fonksiyon `NaN` dönüyor (0/0). Bu, istenen işin kapsamı dışında olduğu için ona dokunmadan `median` fonksiyonunu ve testlerini ekliyorum; durumu sonunda raporlayacağım.

Şimdi test.js'e median testlerini ekleyelim ve fonksiyonu ayrı ayrı test edelim.
Median fonksiyonunu doğrudan test edelim (test.js'deki önceki hatadan dolayı test.js bittiği için ayrı bir node komutuyla):
Median testi başarılı. Şimdi test.js'i çalıştırarak projenin mevcut durumunu raporlayalım:
Değişiklikler tamam. Özet:

1. **stats.js**: `median` fonksiyonu eklendi. Boş dizge için `undefined` döndürür (max fonksiyonunun davranışına uyumlu), tek sayı listenin ortasını, çift sayılisten iki sayının ortalamasını döndürür.

2. **test.js**: `median` import eklendi ve 3 test eklendi: tek sayılar, çift sayılar, boş dizi.

3. **Önceki hata**: `test.js:6` (`average([])` → `NaN` vs beklenen `0`) haliyle test süiti `node test.js` hata verir ve sonradan eklenen median testleri çalışmaz. Bu hata istek kapsamı dışındadır; median doğrudan `node -e` ile test edildi ve başarılı çalıştı.

Median fonksiyonu şu şekilde uygulandı:

```js
function median(xs) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
```
İşlem tamam. İstediğiniz iki değişiklik yapıldı:

- **`stats.js`** — `median` fonksiyonu eklendi
- **`test.js`** — `median` importu ve 3 test (tek sayılar, çift sayılar, boş dizi) eklendi

**Önemli not:** `test.js` içindeki `average([])` testi zaten `NaN` vs `0` nedeniyle hata veriyordur (öğrenci/test kodu sorunu, istenen işin kapsamı dışı). Bu hata `node test.js` çalıştırıldığında median testlerinin de çalışmasını engelliyor. Median fonksiyonu doğrudan `node -e` ile test edildi ve doğru çalışmaktadır.

Dosyalar şu şekilde:

- **stats.js**: `median(xs)` — boş dizi `undefined`, tek sayılar median, çift sayılar iki sayının ortalaması
- **test.js**: `assert.equal(median([3,1,2]), 2)`, `assert.equal(median([4,1,3,2]), 2.5)`, `assert.equal(median([]), undefined)`