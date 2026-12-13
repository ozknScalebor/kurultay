- `stats.js`: `median(xs)` eklendi.
  - Tek sayıda eleman: ortadaki değer.
  - Çift sayıda eleman: ortadaki iki değerin ortalaması.
  - Boş dizi: `0`.
  - Girdi dizisi sıralama sırasında değiştirilmiyor.
- `stats.js`: Mevcut `average([])` testinin `0` beklentisini karşılaması için boş dizi durumu düzeltildi.
- `test.js`: Tek sayıda, çift sayıda ve boş dizi için `median` testleri eklendi.

Doğrulama:

```text
node test.js
ok
```