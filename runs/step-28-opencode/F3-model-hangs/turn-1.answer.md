Baseline test zaten kırmızı: `test.js:6` `average([])` için 0 bekliyor ama mevcut kod NaN dönüyor. Buna dokunmadan `median`'ı ekliyorum.

`median` eklendi (stats.js:14) ve testleri yazıldı (test.js:9-14): sayısal sıralama, girdi dizisini değiştirmez, çift eleman sayısında ortadaki iki sayının ortalaması, boş dizide `undefined`. Yeni testler tek başına çalıştırılınca geçiyor.

`node test.js` hâlâ kırmızı, ancak sebep değişikliğimden önce de var olan `test.js:6` hatası: `average([])` NaN dönerken test 0 bekliyor. Görev dışı olduğu için buna dokunmadım; istersen `average`'ı boş dizide 0 dönecek şekilde düzeltebilirim.