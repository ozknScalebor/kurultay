`median` eklendi (stats.js:10) ve test.js'e testleri yazdım; `node test.js` → `ok`.

Not: `average([])` testi önceden hata veriyordu (NaN !== 0), testin beklediği davranışa uygun olması için boş dizi durumunu `0` yapacak şekilde düzelttim (stats.js:7).