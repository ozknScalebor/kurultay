Line 6 (`average([])`) beklenmedik şekilde patladı — dosyaların güncel haline bakıyorum:

`average([])` testi (6. satır) benim değişikliklerimden önce de patlıyor: `average([])` → `0/0` → `NaN`, dolayısıyla bu test zaten geçemiyordu ve benim testlerim çalışmaya bile gelmiyor. Buna dokunmayacağım ama median'ımı geçici bir betikle doğrulayayım:

`median` eklendi (stats.js:14) ve testleri yazıldı (test.js:8-10); kendi doğrulama betikimde tüm median testleri geçti, betiği sildim.

Ancak dikkat: `node test.js` benim değişikliklerimden önce de patlıyordu — test.js:6'daki `assert.equal(average([]), 0)` başarısız, çünkü `average([])` → `0/0` → `NaN`. Bu mevcut bir hata; nasıl istediğinize karar verin:

- `average` boş dizide `0` döndürsün: `return xs.length ? sum(xs) / xs.length : 0;`
- ya da test beklentisi `NaN` olsun: `assert.ok(Number.isNaN(average([])));`