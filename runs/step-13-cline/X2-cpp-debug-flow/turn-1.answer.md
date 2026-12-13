Ölçüm yapan bir C++ projesi olduğu anlaşılıyor (klasör adı `cpp-olcum`). Önce kod tabanını inceleyip ortalamayla ilgili mantığı bulayım — henüz hiçbir değişiklik yapmayacağım.

Proje küçük; iki kaynak dosyanın tamamını okuyup ortalama hesabını tam olarak doğrulayayım.

İki dosyayı da okudum ve sorunun kaynağını buldum. Teşhisi canlı olarak doğrulamak için repoya hiçbir şey yazmadan (derleme çıktısını `%TEMP%` klasörüne koyarak) küçük bir kontrol çalıştıracağım.

g++ var ve demo dosyası yazıldı. Şimdi derleyip çalıştırıyorum, ayrıca mevcut testleri de koşturup durumun "testlerden geçtiği halde hatalı" olduğunu göstereyim:

Sorunun nedenini buldum; istediğin gibi hiçbir şeyi değiştirmedim, sadece teşhisi canlı olarak doğruladım.

## Nedeni: `average()` kısmen dolu ring'de yanlış bölene bölüyor

`D:\a\_temp\run-work\cpp-olcum\cpp-olcum\src\ring.hpp` içindeki `average()` (satır 21–26):

```cpp
double average() const {
  if (count_ == 0) return 0.0;
  double sum = 0.0;
  for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
  return sum / N;   // <-- hata burada
}
```

- Toplam **yalnızca o anda dolu olan `count_` örnek** üzerinden hesaplanıyor, ama bölünen sayı **kapasite `N`** (ekrandaki `Filter` için 8).
- Cihaz yeni açıldığında ring boş; ilk 8 örnek gelmeden `count_ < 8`. Bu sırada ekrana yazılan değer `toplam / 8` oluyor, doğrusu `toplam / count_` olması gerekirken.
- Ring 8 örnekle dolduğunda `sum / N` doğru sonucu vermeye başlıyor — bu yüzden değer birkaç saniye sonra **kendiliğinden düzeliyor**. Belirttiğin belirtiyle birebir örtüşüyor.

## Canlı doğrulama

Sabit **100.0** ölçen bir sensörü `Filter`'a (8 örneklik ring) besleyip ekranda görünen değeri yazdırdım (repoya dokunmadan, derleme çıktısı `%TEMP%` içinde):

```
ornek  1 -> ekranda gorunen ortalama:  12.50
ornek  2 -> ekranda gorunen ortalama:  25.00
ornek  3 -> ekranda gorunen ortalama:  37.50
ornek  4 -> ekranda gorunen ortalama:  50.00
ornek  5 -> ekranda gorunen ortalama:  62.50
ornek  6 -> ekranda gorunen ortalama:  75.00
ornek  7 -> ekranda gorunen ortalama:  87.50
ornek  8 -> ekranda gorunen ortalama: 100.00   <- ring doldu, artık dogru
ornek  9 -> ekranda gorunen ortalama: 100.00
ornek 10 -> ekranda gorunen ortalama: 100.00
```

Yani açılışta değer gerçeğin `count_/8` katı: lineer bir "ramp" ile 8 örnekte gerçek değere ulaşıyor.

## Testler neden yakalamamış?

`tests\test_ring.cpp` "all tests passed" diyor ama yalnızca şu durumları kapsıyor: tam dolu ring (burada `count_ == N` olduğu için hata görünmez), en eski örneğin atılması, `last()` ve boş ring (0.0). **Yarım dolu ringin ortalaması hiç test edilmiyor** — bu yüzden hata testlerden kaçıyor.

## Küçük not

İlk örnek gelmeden önce `Filter::add`, ring boş olduğu için 0.0 döndürüyor (`count_ == 0` dalı). Bu da aynı "açılışta düşük değer" ailesinden ama asıl görünür etki, yukarıdaki ramp.

## Önerilen çözüm (henüz uygulamadım)

`return sum / N;` yerine `return sum / count_;` yapmak yeterli; ayrıca "yarım dolu ring" durumunu test eden bir vaka eklemek bu regresyonun bir daha kaçmamasını sağlar. İstersen söyle, ikisini de uygulayıp testlerle doğrulayayım.