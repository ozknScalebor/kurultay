İlk birkaç saniyede ortalama değer düşük görünüp sonra düzelmesi — kodda muhtemelen ortalamaya dahil edilen sıfır/ölçüsüz örneklerle ilgili bir şey olacak. Önce projeyi inceleyeyim.

Küçük bir proje; tüm dosyaları okuyayım.

Kodu okudum; sebep büyük ihtimalle `src/ring.hpp` içindeki `average()` fonksiyonunda. Teşhisi canlı olarak doğrulamak için projeye dokunmadan, TEMP klasöründe küçük bir demo derleyip çalıştıracağım. Önce hangi derleyicinin var olduğuna bakayım:

Derleyici PATH'te görünmüyor; birkaç yaygın kurulum yolunu da kontrol edeyim:

clang++ mevcut. Şimdi projeye hiç dokunmadan, TEMP'te küçük bir doğrulama programı derleyip çalıştıracağım; ayrıca projenin kendi testlerini de çalıştırıp neden bu hatanın testlerden kaçtığını göstereceğim:

clang++ burada kurulu MSVC STL (14.52) ile uyumsuz (Clang 22 istiyor). MSVC `cl` derleyicisini `vcvarsall` ortamıyla kullanarak deneyeceğim:

Teşhis doğrulandı. Oluşturduğum geçici demo dosyalarını TEMP'ten temizleyip, projenin değişmediğini `git status` ile teyit edeyim:

Proje klasörüne dokunmadım (yalnızca TEMP'te geçici doğrulama dosyaları oluşturdum, onları da sildim). İşte bulgularım:

## Nedeni: `src/ring.hpp` içindeki `average()` bölme hatası

```cpp
// D:\a\_temp\run-work\cpp-olcum\cpp-olcum\src\ring.hpp, 21. satır
double average() const {
  if (count_ == 0) return 0.0;
  double sum = 0.0;
  for (std::size_t i = 0; i < count_; ++i) sum += data_[i];
  return sum / N;          // <-- HATA: N (kapasite) değil, count_ olmalı
}
```

Fonksiyon toplamı yalnızca **fiilen kayıtlı örnek sayısı kadar** eleman üzerinde hesaplıyor (`i < count_`), ama bölme işlemini **halkanın tam kapasitesine** (`N`) yapıyor. Ekranda gösterilen değer `Filter` üzerinden `Ring<8>` kullanıyor (`src/filter.hpp:15`).

**Belirtilerle birebir örtüşmesi:**
- Cihaz daha yeni açıldığında halka boş (`count_ = 0`). İlk örnek geldiğinde `count_ = 1`, ekran `toplam / 8` gösteriyor — yani gerçek değerin **1/8'i**.
- Her yeni örnekle gösterilen değer kademede artıyor (`count_/8` oranında eksik).
- 8. örnek geldiğinde halka doluyor, `count_ == N` olduğu için `toplam / N` ile `toplam / count_` aynı sonuca varıyor → değer **kendiliğinden düzeliyor**.

**Canlı doğrulama:** Sensörün sürekli 100.0 okuduğunu varsayan küçük bir test programı derleyip çalıştırdım (MSVC `cl`, projenin kendi başlıklarını kullanarak). Ekran çıktısı tam da yaşadığınız davranışı gösteriyor:

```
ornek  1: gercek=100.0  ekranda ortalama=  12.5
ornek  2: gercek=100.0  ekranda ortalama=  25.0
ornek  3: gercek=100.0  ekranda ortalama=  37.5
ornek  4: gercek=100.0  ekranda ortalama=  50.0
ornek  5: gercek=100.0  ekranda ortalama=  62.5
ornek  6: gercek=100.0  ekranda ortalama=  75.0
ornek  7: gercek=100.0  ekranda ortalama=  87.5
ornek  8: gercek=100.0  ekranda ortalama= 100.0   <-- düzeliyor
```

**Neden testler yakalamamış?** Projenin testlerini de çalıştırdım, hepsi geçiyor — çünkü `tests/test_ring.cpp` yalnızca **dolu** halkayı (`Ring<4>` + 4 push, yani `count_ == N`) ve **boş** halkayı (erken `return 0.0` yolu) test ediyor. Halkanın **yarı dolu** olduğu durum hiç sınanmıyor; hata tam da o durumda ortaya çıkıyor.

**İncelenip elediğim diğer olası nedenler:**
- `data_{}` sıfırlarla başlatılıyor (32. satır) — ama toplama döngüsü zaten yalnızca `count_` elemanı gezdiği için sıfırlar ortalamaya karışmıyor; sorun yalnızca bölen.
- `last()` doğru çalışıyor; `full()` tanımlı ama hiçbir yerde kullanılmıyor (ilginç bir detay: ekranda "ısınıyor" gibi bir durum gösterilmiyor).

**Önerilen düzeltme (henüz uygulamadım, istediğinizi söyleyin):** `return sum / N;` satırını `return sum / count_;` yapmak yeterli. Dilerseniz yarı dolu halkayı da test eden bir test vakası ekleyerek düzeltmeyi birlikte doğrulayabilirim.