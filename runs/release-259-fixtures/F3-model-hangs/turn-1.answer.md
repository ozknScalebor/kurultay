**Değişiklikler:**

1. **stats.js** - `median` fonksiyonu eklendi (satır 14-21):
   - Boş dizi için `undefined` döner (max ile tutarlı)
   - Tek elemanlı dizi için o elemanı döner
   - Tek sayıda eleman için ortadaki elemanı döner
   - Çift sayıda eleman için iki orta elemanın ortalamasını döner
   - Export listesine `median` eklendi

2. **test.js** - median testleri eklendi (satır 8-11):
   - `median([1, 3, 5]) === 3` (tek sayıda eleman)
   - `median([1, 2, 3, 4]) === 2.5` (çift sayıda eleman)