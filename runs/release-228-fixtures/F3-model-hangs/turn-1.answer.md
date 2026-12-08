T1 tamamlandı: stats.js'e `median(xs)` fonksiyonu eklendi ve export edildi; test.js'e 7 yeni assertion eklendi (require satırı da `median`'ı içerecek şekilde güncellendi).

Davranış: dizi sayısal olarak sıralanıp (girdi dizisi kopyalanarak, mutasyon yok) tek sayıda elemandaysa ortadaki eleman, çift sayıda ise ortadaki ikisinin ortalaması dönüyor; boş dizi için `undefined` dönüyor (max ile tutarlı).

Testler (mevcut stille uygun): median([3,1,2]) === 2, median([4,1,3,2]) === 2.5, median([5]) ===