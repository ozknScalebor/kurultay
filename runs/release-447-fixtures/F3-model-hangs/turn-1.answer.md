Test hatası önceden var olan bir satırda (test.js:6, `average([])`). Değişiklikten önce de başarısız olduğundan emin olmak için kontrol edeyim:

`median` fonksiyonu stats.js:14'e eklendi, testleri test.js'e yazıldı; median testleri geçiyor.

Ancak dikkat: `node test.js` zaten benim değişikliğimden önce başarısızdı — önceden var olan `assert.equal(average([]), 0)` (test.js:6) hatalı, çünkü `average([])` boş dizide `0/0 = NaN` döndürüyor. Bunu sizin isteğiniz dışında düzeltmedim; isterseniz düzeltebilirim.