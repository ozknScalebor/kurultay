Önce mevcut dosyaları okuyayım.

`median` fonksiyonunu ekleyip testini yazıyorum.

Testleri çalıştırayım.

Tamamlandı, testler geçiyor (`node test.js` → `ok`).

**stats.js** – `median` eklendi ve export edildi:
- Boş dizi → `undefined` (`max` ile aynı davranış)
- Giriş dizisini mutasyona uğratmadan sıralar (`[...xs].sort((a, b) => a - b)` — sayısal sıralama)
- Tek sayıda eleman → ortanca eleman; çift sayıda → ortadaki iki elemanın ortalaması

**test.js** – eklenen testler:
- `median([4, 1, 3, 2, 5])` → `3` (tek sayıda, karışık sırada)
- `median([4, 1, 2, 3])` → `2.5` (çift sayıda)
- `median([10, 2])` → `6`
- `median([])` → `undefined`