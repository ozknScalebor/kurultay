Klasördeki dosyaları inceleyerek başlayacağım — proje yapısını ve ekran/ortalama hesabının yapıldığı kodu bulmam gerekiyor.

Küçük bir proje. Tüm dosyaları okuyorum:

Kod okundu. Teşhisi doğrulamak için projedeki hiçbir dosyayı değiştirmeden, sistem geçici klasöründe küçük bir doğrulama programı derleyip çalıştıracağım. Önce mevcut derleyiciyi kontrol ediyorum:

g++ mevcut. Şimdi teşhisi canlı olarak doğrulayacak küçük bir programı **proje klasörüne dokunmadan**, geçici klasörde derleyip çalıştırıyorum:

Araç çağrısını düzgün biçimde göndererek tekrar deniyorum:

Teşhis doğrulandı. Son olarak proje dosyalarına dokunulmadığını doğrulayayım:

Kodu inceledim, nedenini buldum ve küçük bir doğrulama programıyla canlı olarak kanıladım. Proje dosyalarına **hiç dokunmadım** (tek yazdığım şey, `%TEMP%\olcum_dogrulama\repro.cpp` içindeki geçici doğrulama programı).

## Nedeni: `src\ring.hpp` içindeki `average()` bölmesi

Sorun `D:\a\_temp\run-work\cpp-olcum\cpp-olcum\src\ring.hpp` dosyasının 21–26. satırlarında:

```cpp
double average() const {
    if (count_ == 0) return 0.0;
    double sum = 0.0;
    for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
    return sum / N;          // <-- Hata burada
}
```

Toplam, **halkada o an bulunan `count_` örnek** üzerinden hesaplanıyor; ama bölümme sabit kapasite **`N`** (8) ile yapılıyor. Doğrusu `sum / count_` olması gerekir.

## Belirtiyle birebir örtüşmesi

Cihaz yeni açıldığında `count_` 0'dan başlayıp her örnekle 1 artıyor ve 8'e ulaşınca doluyor. Bu sürede ekrandaki ortalama, gerçek değerin tam olarak `count_/N` katı görünür:

- 1. örnekten sonra: gerçek değer × 1/8 (çok düşük)
- 2. örnekten sonra: × 2/8 … her örnekle doğru değere doğru lineer biçimde yaklaşıyor
- 8. örnekten sonra: halka dolar, `count_ == N` olur, bölme "tesadüfen" doğru düşer ve gösterim kendiliğinden düzelir — kalıcı olarak doğru kalır.

Yani "ilk birkaç saniye düşük, sonra kendiliğinden düzeliyor" tablosu tam olarak bu: süre = 8 örnek / örnekleme hızınız (ör. saniyede 2 örnekle ~4 saniye).

## Canlı doğrulama (sabit 100 ölçen bir sensör simülasyonu)

```
sensor=100, ornek  1 -> ekrandaki ortlama:  12.50
sensor=100, ornek  2 -> ekrandaki ortlama:  25.00
sensor=100, ornek  3 -> ekrandaki ortlama:  37.50
sensor=100, ornek  4 -> ekrandaki ortlama:  50.00
sensor=100, ornek  5 -> ekrandaki ortlama:  62.50
sensor=100, ornek  6 -> ekrandaki ortlama:  75.00
sensor=100, ornek  7 -> ekrandaki ortlama:  87.50
sensor=100, ornek  8 -> ekrandaki ortlama: 100.00   <- halka doldu, düzeldi
sensor=100, ornek  9 -> ekrandaki ortlama: 100.00
sensor=100, ornek 10 -> ekrandaki ortlama: 100.00

Ring<4> icinde {1,2} varken average() = 0.75 (beklenen 1.5)   <- birim seviyesinde kanıt
```

## Neden mevcut testler yakalamadı

`tests\test_ring.cpp` ortalamayı yalnızca **halka doluyken** (2.5, 3.5) ve **boşken** (0) sınıyor. Halka doluyken `count_ == N` olduğu için `sum / N` yanlış bölme bile doğru sonuç veriyor ve testler geçiyor. **Kısmen dolu** durumun testi yok — dolmamış halkada hata birim seviyesinde ortaya çıkıyor (yukarıdaki {1,2} → 0.75 kanıtı).

## Önerilen düzeltme (henüz uygulanmadı)

1. `ring.hpp` 25. satır: `return sum / N;` → `return sum / count_;`
2. `test_ring.cpp` içine kısmen dolu halkayı sınayan bir vaka eklemek (ör. `Ring<4>` içine 1 ve 2 push'layıp `average() == 1.5` beklemek) — bu test, düzeltme öncesi kırmızı, sonrası yeşil olmalı.

İstersen bir sonraki adımda bu değişiklikleri uygulayıp testlerle doğrulayabilirim.