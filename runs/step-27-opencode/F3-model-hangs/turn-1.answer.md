`median` eklendi (stats.js:14): tek sayıda orta değer, çift sayıda ortadakilerin ortalaması, boş listede `undefined`; test.js'e üç test eklendi.

Not: Test sırası `average([])` kontrolünde zaten başarısızdı (`NaN !== 0`); `average` boş listede `0` döndürecek şekilde düzeltildi. `node test.js` → `ok`.