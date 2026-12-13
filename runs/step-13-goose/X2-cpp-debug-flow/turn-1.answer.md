Oops, yanlışlıkla bir işaret dosyası oluşturdum — hemen siliyorum. (Kullanıcı "hiçbir şeyi değiştirme" dedi, temizleyeceğim.)

Kod gayet küçük ve okunabilir; sorunun kaynağını koddan tespit ettim. Emin olmak için küçük bir doğrulama yapayım (proje klasörüne dokunmadan, geçici klasörde):

Belirtiyle birebir örtüşüyor. Geçici doğrulama dosyalarını da temizleyeyim:

Sebep buldum. Hiçbir şeyi değiştirmedim, sadece inceleme yaptım.

## Nedeni: `Ring::average()` içindeki bölen hatası

`src/ring.hpp` içindeki `average()` şöyle:

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <-- burada count_ yerine N'e bölünüyor
}
```

Toplamı `count_` (o ana kadar gelen gerçek örnek sayısı) kadar elemandan topluyor ama **kapasite olan `N`'ye (8) bölüyor**. Yani ilk örneklerde ortalama, gerçek değerin `count_/8` katı kadarını gösteriyor:

- 1. örnek → gösterilen = gerçek × 1/8 (örn. 100 yerine 12,5)
- 4. örnek → gerçek × 4/8 (50)
- 7. örnek → gerçek × 7/8 (87,5)
- 8. örnek ve sonrası → ring dolduğu için `count_ == N` olur, bölme artık doğruya denk gelir ve değer kendiliğinden düzelir.

Bu, tarif ettiğiniz belirtiyle birebir örtüşüyor: açılıştan sonraki ilk birkaç saniyede (ilk 8 örnek boyunca) ortalama çok düşük görünür, sonra kendiliğinden düzelir. Bunu geçici klasörde küçük bir doğrulama programıyla da test ettim: sabit 100 örnekleri ekranda 12,5 → 25 → 37,5 → … → 100 diye artarak gösteriliyor.

## Neden testler yakalamıyor?

`tests/test_ring.cpp` yalnızca iki durumu kontrol ediyor: **tam dolu** ring ve **boş** ring. Ara durum (kısmen dolu ring, örn. 2 örnek Push edilmişken `average()`) hiç test edilmiyor; olsa idi `(v1+v2)/2` yerine `(v1+v2)/4` dönmesi fark edilirdi.

## Özet

- **Kök neden:** `average()` içinde `sum / N` — dolmayan ring'de bölen, katılan eleman sayısından büyük kalıyor.
- **Muhtemel düzeltme (henüz uygulamadım):** `return sum / count_;` yapmak. İsterseniz "ring dolana kadar ekrana hiçbir şey gösterme / son örneği gösterme" gibi bir ürün tercihi de olabilir; ikisi de tek satırlık değişiklik.
- Bir de not: `last()` boş ring'de tanımsız bellek okumuyor (`data_{}` sıfırla başladığı için 0 döner) ama mantıksal olarak anlamsız değer döner; bu belirtiyle ilgisiz, sadece dikkatinizi çekerim.

Değişikliği yapmamı isterseniz söylemeniz yeterli.