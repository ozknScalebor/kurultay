İşlem tamam. `stats.js` dosyasına `median` fonksiyonu eklendi ve `test.js`'e median testleri yazıldı. Testler başarılı bir şekilde çalışıyor.

**Yapılan değişiklikler:**

1. **stats.js** – `median(xs)` fonksiyonu eklendi:
   - Boş dizi için `undefined` döndürür
   - Tek sayı elemanlıysa ortanca (center) değeri
   - Çift sayı elemanlıysa iki orta değerin ortalaması

2. **test.js** – `median` fonksiyonu için testler eklendi:
   - `median([1, 2, 3])` → `2` (tek elemanlı dizi)
   - `median([1, 2, 3, 4])` → `2.5` (çift elemanlı dizi)
   - `median([9, 3, 1])` → `3` (karıştırılmış dizi)
   - `median([])` → `undefined` (boş dizi)

3. **Düzenleme**: `average([])` testi zaten `0` beklentisi taşıyordu, o yüzden `average` fonksiyonu boş diziyi `0` olarak ele alacak şekilde güncellendi.

Komutla testleri çalıştırmak için:
```
node test.js
```
Çıktı: `ok`