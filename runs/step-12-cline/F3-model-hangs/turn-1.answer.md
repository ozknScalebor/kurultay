Önce projenin yapısını ve mevcut kod düzenlerini inceleyeyim, sonra planımı netleştirip `median` fonksiyonunu ekleyeceğim.

Küçük bir proje. Tüm dosyaları okuyup mevcut yapmayı anlayayım:

Proje yapısı net: `stats.js` içinde küçük istatistik yardımcıları (`sum`, `average`, `max`) var, `test.js` ise `node:assert/strict` ile basit eşitlik testleri yapıyor ve `node test.js` ile çalışıyor.

**Planım:**
1. `stats.js`'e mevcut stile uygun bir `median` fonksiyonu ekleyeceğim:
   - Girdi dizisini **mutasyona uğratmadan** sayısal olarak sıralayacak (`[...xs].sort((a, b) => a - b)` — dizge sıralaması `[10, 9]` gibi hatalara yol açar, bu yüzden karşılaştırıcı şart)
   - Tek sayıda elemanda ortadaki, çift sayıda elemanda iki orta elemanın ortalamasını döndürecek
   - Boş dizi için `undefined` döndürecek (`max` ile tutarlı)
2. `median`'ı `module.exports`'a ekleyeceğim.
3. `test.js`'e testler ekleyeceğim: tek/çift elemanlı diziler, sırasız girdi, boş dizi ve orijinal dizinin değişmediği kontrolü.
4. `node test.js` ile doğrulayacağım.

Her iki dosya da güncellendi. Şimdi testleri çalıştırıp doğrulayayım:

Testler geçti. Son dosya içeriklerini de kontrol edeyim:

Tamamlandı ✅ İşte yaptıklarımın özeti:

## Değişiklikler

**`stats.js`** — Mevcut stilin (kısa yardımcı fonksiyonlar, boş dizi davranışı `max` ile tutarlı) devamı olarak `median` eklendi:

```js
function median(xs) {
  if (!xs.length) return undefined;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
```

Önemli tasarım noktaları:
- **Sayısal sıralama:** `(a, b) => a - b` karşılaştırıcısı kullanıldı; varsayılan dizge sıralaması `[9, 10, 100]` gibi durumlarda yanlış sonuç verirdi (bu duruma özel bir test de ekledim).
- **Mutasyon yok:** `[...xs]` kopyası üzerinde sıralanıyor; çağıranın orijinal dizisi değişmiyor.
- **Tek/çift uzunluk:** Tek sayıda elemanda ortadaki eleman, çift sayıda iki orta elemanın ortalaması döner.
- **Boş dizi:** `undefined` döner (`max` fonksiyonunun davranışıyla tutarlı; `average` ise 0 döndürdüğü için oradaki kalıba uymadım).

**`test.js`** — `median` import edilip 5 test eklendi:
- Tek elemanlı sırasız dizi: `median([3, 1, 2]) === 2`
- Çift elemanlı dizi: `median([4, 1, 3, 2]) === 2.5`
- Dizge sıralaması tuzağı: `median([10, 9, 100]) === 10`
- Boş dizi: `median([]) === undefined`
- Girdi mutasyonu: `median([5, 1]) === 3` ve orijinal dizi `deepEqual` ile `[5, 1]` olarak doğrulanıyor

## Doğrulama

`node test.js` (projenin standart test komutu) çalıştırıldı → çıktı `ok`, tüm testler geçiyor.