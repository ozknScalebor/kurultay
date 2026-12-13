Proje basit bir istatistik yardımcıları modülü. `median` fonksiyonunu ekliyorum:

Satır sonları farklı olabilir; daha küçük bir bölümle deniyorum:

Çok satırlı eşleşme satır sonu karakterleri (CRLF) yüzünden tutmuyor; tek satırlık düzenlemeler çalışıyor. Python ile fonksiyonu ekleyeyim:

Şimdi `test.js` dosyasına testleri ekliyorum:

Gereksiz bir satır ekledim; temizliyorum:

Tamamlandı. `node test.js` çalıştırıldı ve tüm testler geçti (`ok`).

**Yapılan değişiklikler:**

1. **`stats.js`** — `median` fonksiyonu eklendi:
   - Boş dizide `undefined` döner (`max` ile aynı davranış).
   - Diziyi kopyalayarak sıralar, orijinal diziyi değiştirmez.
   - Tek sayıda eleman varsa ortadaki elemanı, çift sayıda varsa ortadaki iki elemanın ortalamasını döner.
   - `module.exports` listesine eklendi.

2. **`test.js`** — Dört test eklendi:
   - `median([3, 1, 2])` → `2` (tek elemanlı, sırasız giriş)
   - `median([4, 1, 3, 2])` → `2.5` (çift elemanlı)
   - `median([7])` → `7` (tek eleman)
   - `median([])` → `undefined` (boş dizi)
   - Ayrıca fonksiyonun giriş dizisini değiştirmediği `deepEqual` ile doğrulanıyor.