Önce hata düzeltmesini ve yeni testi yapıyorum.

Şimdi derleyip çalıştırıyorum (çalıştırılabilir dosyayı proje ağacını kirletmemesi için geçici dizine yazıyorum).

Tamamlandı. Yapılanlar ve sonuç:

**Düzeltme** — `src\ring.hpp`, `Ring::average()` içinde tek satır:
- `return sum / N;` → `return sum / count_;` (bölme artık gerçek örnek sayısına yapılıyor)

**Eklenen testler** — `tests\test_ring.cpp` (bu durumu hiçbiri kontrol etmiyordu):
- `a partially filled ring` — `Ring<8>` (cihazın kullandığı boyut), 10, 20, 30 push → ortalama 20 bekleniyor
- `the filter during warm-up` — aynı senaryo `Filter` üzerinden, yani ekranda gördüğün yol (`f.add(...)` dönüş değeri)

**Derleme ve çalıştırma** — `g++ -std=c++17 -Wall -Isrc`, uyarı yok, çıkış kodu 0:

```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   the filter during warm-up
ok   an empty ring
all tests passed
```

6/6 test geçti. Not: eklenen test eski kodda başarısız olurdu — `sum / N` ile aynı girdiler 20 değil 7.5 döndürüyordu; yani test bu hatayı artık yakalıyor. Çalıştırılabilir dosyayı proje ağacına yazmadım, geçici dizinde derledim.