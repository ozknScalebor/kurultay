## Plan

1. `stats.js`: add a `median(xs)` helper next to the existing ones (sorted copy, so the input array isn't mutated; odd count → middle element, even count → mean of the two middle elements; empty array → `undefined`, matching `max`'s "no value" convention). Also export it.
2. `stats.js`: I noticed the existing test `average([]) === 0` currently fails because `average([])` evaluates to `NaN` (0/0) — the test suite aborts before reaching any new test. I'll make `average` return `0` for an empty array so the project's own stated contract holds and the suite can run green.
3. `test.js`: add `median` assertions (odd length, even length, single element, unsorted input, empty input, and that the input array isn't mutated).
4. Run `node test.js` and re-read the edited files to verify.

Applying the changes now.

## Tamamlandı

**`D:\a\_temp\run-work\unicode\çalışma alanı\kütüphane projesi\stats.js`**
- `median(xs)` fonksiyonu eklendi: girdi dizisinin kopyasını sayısal olarak sıralar (asıl dizi mutasyona uğramaz), tek elemanlı/tek sayıda ise orta elemanı, çift sayıda ise ortadaki iki elemanın aritmetik ortalamasını döndürür. Boş dizi için `undefined` döner — bu, aynı modüldeki `max` fonksiyonunun "değer yok" davranışıyla uyumludur.
- Fonksiyon `module.exports` içine eklendi.

**`D:\a\_temp\run-work\unicode\çalışma alanı\kütüphane projesi\test.js`**
- `median` için testler eklendi: tek sayıda eleman (`[1,5,3] → 3`), çift sayıda eleman (`[4,1,3,2] → 2.5`), tek elemanlı dizi, boş dizi (`undefined`), sırasız girdi ve girdi dizisinin değiştirilmediğinin doğrulanması.

**Ek olarak düzeltilen mevcut hata:** Test paketi, `median` testlerine ulaşmadan önce zaten çöküyordu; `average([])` ifadesi `sum([]) / 0` = `NaN` üretiyordu, ama mevcut test `0` bekliyordu. `average` boş dizi için artık `0` döndürüyor (`xs.length ? ... : 0`), böylece projenin kendi test beklentisi tutturuluyor.

**Doğrulama:** `node test.js` çalıştırıldı → `ok`, çıkış kodu `0` (tüm testler geçiyor).

Varsayım/not: Boş dizi için medyanın `undefined` olması seçildi; isterseniz `0` veya `NaN` dönecek şekilde değiştirebilirim.