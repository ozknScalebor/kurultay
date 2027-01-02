Önce mevcut dosyaları okuyup yapısını inceleyeyim.

Proje yapısı basit: `stats.js` içinde küçük yardımcı fonksiyonlar, `test.js` içinde `assert` tabanlı testler var. Önce mevcut testlerin durumunu görmek için baseline'ı çalıştırayım.

Baseline'da önemli bir bulgu var: **test.js 6. satırdaki `average([])` testi zaten baştan beri geçersiz** (`average([])` → `NaN`, beklenen `0`). Bu benim değişiklikimden önce var olan bir durum; dokunmadan, sadece rapor edeceğim.

Şimdi `median` fonksiyonunu ve testini ekliyorum:

Test dosyasını ve `median` doğrulamasını çalıştırıyorum:

Tamamdır. Yaptığım değişiklikler:

**`stats.js`** — `median` fonksiyonu eklendi ve dışa aktarıldı:
```js
function median(xs) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
```
Tek sayıda eleman için ortadaki, çift sayıda ise ortadaki iki değerin ortalamasını döner; orijinal diziyi sıralamadan kopya üzerinde çalışır.

**`test.js`** — import'a `median` eklendi ve iki test yazıldı:
- `median([3, 1, 2])` → `2` (tek sayıda)
- `median([4, 1, 3, 2])` → `2.5` (çift sayıda)

**Doğrulama sonuçları (dürüst rapor):**
- `median` testleri geçiyor: ayrı bir çalıştırmada `median ok` çıktısı aldım (tek eleman ve "girdi dizisi değişmedi" kontrolleriyle birlikte; exit 0).
- Ancak `node test.js` hâlâ **1 ile hata veriyor**. Bunun nedeni benim değişikliğim değil: daha baştan, ben dokunmadan önce de **test.js 6. satırındaki `assert.equal(average([]), 0)` testi başarısızdı** (`average([])` → `NaN !== 0`). Bu test daha önce de kırıktı ve hata attığı için testleri durdurup arkasındaki satırlara geçmiyor.

İsterseniz bu önceden var olan `average([])` sorununu da düzeltebilirim — ya `average` boş dizi için `0` döndürecek şekilde değişir, ya da test beklentisi güncellenir. Hangisini istediğinizi söylemeniz yeterli.