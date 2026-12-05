Bug düzeltildi. Yaptığım iş:

**Sorun:** `stats.js`'teki `average(xs)` fonksiyonu `sum(xs) / xs.length` hesaplıyordu; boş dizide bu `0 / 0 = NaN` döndürüyordu.

**Değişiklik:** `stats.js:6-8` — `average` artık `xs.length ? sum(xs) / xs.length : 0` döndürüyor. Bu, dosyadaki `max` fonksiyonunun (`xs.length ? ... : undefined`) mevcut ternary stiline uygun ve fonksiyonun saflığını koruyor. Boş dizi sözleşmesi artık sum/max ile tutarlı şekilde `0`. test.js'e yeni test eklemeye gerek kalmadı: istenen