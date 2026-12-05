"average" fonksiyonu boş dizide NaN dönmekteydi; artık 0 döner.

Yapılan değişiklik:
- stats.js (7. satır): `average` artık `xs.length ? sum(xs) / xs.length : 0` şeklinde boş dizi için 0 döner. Boş olmayan diziler için davranış değişmedi; dosyadaki mevcut `max` ternary stiliyle uyumlu.

Doğrulama:
- Düzeltmeden önce `node test.js` çalıştırıldı ve hata tekrarlandı: test.js:6'daki `assert.equal(average([]), 0)` strict modda `NaN !== 0` AssertionError verdi (bu, süitenin tek başarısızlığıydü ve doğ