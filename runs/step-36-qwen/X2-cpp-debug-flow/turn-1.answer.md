Projedeki dosyalara bakıp ekran ortalamasının ilk saniyelerde düşük görünmesinin olası nedenini araştıracağım. Önce kaynak dosyaları okuyorum.

Koda baktım, hiçbir şey değiştirmedim. Sebep net görünüyor.

## Bulgu

Sorun `src\ring.hpp` içindeki `Ring::average()` fonksiyonunda (25. satır):

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;   // <-- toplam count_ örnek üzerinden ama N'e bölünüyor
}
```

Toplam, sadece o ana kadar gelen `count_` örnek üzerinden hesaplanıyor; ama sabit kapasite `N`'ye (burada 8) bölünüyor. Halka dolmadığı sürece ortalama gerçekte `count_ / N` katı kadar düşük çıkıyor.

## Belirtiyle birebir örtüşmesi

- Cihaz açıldığında halka boş; ilk birkaç saniyede `count_ < 8`. Örneğin ilk örnek 100,0 ise ekranda `100/8 = 12,5` görünüyor — yani çok düşük.
- 8 örnek birikince `count_ == N` olur, `sum / N` doğru sonucu verir ve değer kendiliğinden düzelir. Birkaç saniye sonra düzelmesinin nedeni bu: düzelme, örnek sayısının kapasiteye ulaşmasıyla geliyor, kod düzelmiyor.

## Testlerin bunu neden yakalamadığı

`tests\test_ring.cpp` dolu halkayı (`count_ == N`) ve boş halkayı (`count_ == 0`, özel durum 0 döndürüyor) test ediyor; **kısmen dolu** durumu (`0 < count_ < N`) hiç denemiyor. O yüzden testler yeşil kalıp da hata görülmediyor. Dolu halka durumunda `sum / N` zaten doğru olduğu için mevcut testler bu hatayı gösteremez.

## Çözüm önerisi (henüz uygulamadım)

`return sum / N;` yerine `return sum / count_;` yapmak yeterli. İsterseniz kısmen dolu halkayı da kontrol eden bir test ekleyerek bunu doğrulayabilirim — söylemeniz yeterli.