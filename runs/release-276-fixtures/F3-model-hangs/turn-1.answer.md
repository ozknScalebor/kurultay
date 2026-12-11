`stats.js` içine `median(xs)` fonksiyonu eklendi ve `module.exports` ile dışa aktarıldı. Fonksiyon girdi dizisini kopyalayıp sayısal olarak sıralıyor (girdi mutasyona uğramıyor); tek sayıda elemanlı dizide ortadaki elemanı, çift sayıda elemanlı dizide iki ortadaki elemanın aritmetik ortalamasını döndürüyor.

Boş dizi davranışı için doğal okuma olarak `undefined` seçildi (mevcut `max([])` sözleşmesiyle tutarlı; ortancası olmayan küme için `0` dönmek yerine “değer yok” anlamı taşıyor). Bu okuma somut sayılarla teste bağlandı: `median([]) === undefined`.

`test.js` içine mevcut stil ile şu testler eklendi: tek sayıda elemanlı (`median([3, 1, 2]) === 2`), çift sayıda elemanlı (`median([4, 1, 3, 2]) === 2.5`), tek elemanlı (`median([7]) === 7`), boş dizi (`median([]) === undefined`) ve girdi dizisinin sıralanıp değiştirilmediğinin doğrulandığı `assert.deepEqual` kontrolü.

Doğrulama: `node test.js` komutu çalıştırıldı, çıkış kodu 0 ve `ok` çıktısı alındı.