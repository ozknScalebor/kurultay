Proje basit bir istatistik yardımcı modülü. Önce mevcut testlerin durumuna bakıp, sonra `median` fonksiyonunu ekleyeyim.

Mevcut baseline'de halihazırda başarısız bir test var: test.js, `average([])` için 0 bekliyor ama `average` boş dizide `NaN` döndürüyor (0/0). Testin niyeti açık olduğu için (test zaten 0 bekliyor) `average`'ı testin beklediği davranışa uydurup, asıl istenen `median`'ı ekleyeceğim.

Tamamdır, testler geçiyor (`node test.js` → `ok`).

Yapılan değişiklikler:

**stats.js** — `median` fonksiyonu eklendi (`stats.js:10`):
- Girdiyi sıralanmış bir kopya üzerinde çalışıyor (orijinal dizi değişmiyor)
- Tek sayıda elemanda ortadaki, çift sayıda elemanda iki orta değerlerin ortalamasını döndürüyor
- Boş dizide `undefined` döndürüyor (`max` ile aynı yaklaşım)

**test.js** — `median` için testler eklendi:
- Tek sayıda eleman: `[5, 1, 3]` → `3`
- Çift sayıda eleman: `[4, 1, 3, 2]` → `2.5`
- Tek eleman: `[7]` → `7`
- Boş dizi → `undefined`
- Girdi dizisinin sıralama sonrası bozulmadığının kontrolü

Bir not: Başlamadan önce mevcut testler zaten başarısızdı — `test.js:6` satırındaki test `average([])` için `0` bekliyordu ama `average` boş dizide `NaN` döndürüyordu (0/0). Testin beklediği davranış net olduğu için `average`'ı boş dizide `0` döndürecek şekilde tek satırlık bir düzeltme yaptım (`stats.js:8`); aksi halde testlerin arkasındaki `median` testlerine hiç ulaşılamayacaktı. Bunu istemezsen geri alabilirim.