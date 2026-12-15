`stats.js` ve `test.js` dosyalarını okuyup mevcut yapıya uygun şekilde `median` fonksiyonunu ekleyeceğim.

Önce mevcut testlerin durumunu kontrol edeyim:

`median` eklemeden önce bir şey dikkatimi çekti: mevcut test dosyası zaten başarısız. `test.js:6` satırındaki `assert.equal(average([]), 0)` testi, `average([])` `NaN` döndüğü için hata veriyor ve dosyanın geri kalanındaki testlerin (ekleyeceğim median testleri dahil) çalışmasını engelliyor.

Cevap gelmediği için kapsam dışına çıkmadan ilerliyorum: mevcut bozuk `average` testine dokunmadan sadece `median` ve testlerini ekliyorum.

Şimdi dosyaları çalıştıralım. Önce `node test.js`'ı deneyelim (önceden var olan `average([])` hatası nedeniyle 6. satırda duracağı):
Kabul ediliyor: `node test.js` 6. satırdaki `average([])` hatasıyla duruyor (önceden var olan, dokunmadıgım). Median testlerinin çalışıp çalışmadığını doğrulamak için `node -e` yardımcı komutunu kullanarak stats'ı doğrudan test edelim:
`median` fonksiyonu ve testleri eklendi. İşte sonuçlar:

**Dosyalar güncellendi:**
- `stats.js` — `median` fonksiyonu ve export eklendi
- `test.js` — `median` import + 4 test claim edilmiş

**Median test sonuçları (direct verification):**
- `median([3, 1, 2])` → `2` (tek sayı, orta değer)
- `median([4, 1, 3, 2])` → `2.5` (çift sayı, iki orta değerin ortalaması)
- `median([7])` → `7` (tek elemanlı dizi)
- `median([])` → `undefined` (boş dizi; `max` ile tutarlı)

**`node test.js` çalıştırma durumu:**
Mevcut `test.js:6` satırı `assert.equal(average([]), 0)` zaten başarısız (`NaN !== 0`) ve bu satır test çalıştırısının başında durduğu için median testleri asla yürütülmedi. Bu hata benim yaptığım değişiklikten ziyade projenin özkısmı. Bu satırı düzeltirseniz, median testleri de `ok` çıktısıyla birlikte geçer.

**İleride (opsiyonel):**
`average([])` test satırını `assert.equal(average([]), 0)` yerine `undefined` bekleyen veya `average([])`'ı boş dizide `0` döndürerek düzeltebilirim — isterseniz. Yalnızca median ile ilgili hedefiniz yerine_getir already tamamlandığına dair.