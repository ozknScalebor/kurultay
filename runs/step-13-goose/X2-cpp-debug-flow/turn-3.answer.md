İlk düzenleme (hata düzeltmesi) başarılı, test eklemesi eşleşmedi — daha kısa bir tutturucuyla tekrar deniyorum:

İki düzenleme de tamam. Şimdi testleri derleyip çalıştırıyorum; ayrıca yeni testin gerçekten eski hatayı yakaladığını kanıtlamak için hatalı sürümün geçici bir kopyasını da hazırlıyorum:

Düzeltilmiş kodda derleme temiz ve **5 testin tamamı geçiyor**. Kanıt kısmı için geçici kopyayı ayrı bir komutla hazırlayayım (önceki zincirdeki `2>nul` sözdizimi hatası verdi):

Şimdi aynı test dosyasını hatalı (eski) header'larla derleyip çalıştırıyorum — yeni testin FAIL vermesi gerekiyor:

Tamamlandı. Özet:

## Yapılan değişiklikler

**1. Düzeltme — `src\ring.hpp`:** `average()` içindeki hatalı bölen düzeltildi:
```cpp
return sum / count_;   // önce: sum / N
```

**2. Yeni test — `tests\test_ring.cpp`:** Tam senaryonuza karşılık gelen, kısmen dolu ring durumu eklendi:
```cpp
olcum::Ring<4> partial;
partial.push(10.0);
partial.push(20.0);
partial.push(30.0);
eq(20.0, partial.average(), "a partially filled ring");
```

## Derleme ve çalıştırma sonuçları

**Düzeltilmiş kodla** (`g++ -std=c++17 -Wall`, uyarı yok):
```
ok   a full ring
ok   the oldest sample is pushed out
ok   the newest sample
ok   a partially filled ring
ok   an empty ring
all tests passed
```

**Kanıt — yeni test eski hatayı yakalıyor:** Aynı test dosyasını bilerek eski (hatalı) `average()` ile derledim:
```
FAIL a partially filled ring: expected 20, got 15
1 test(s) failed
```
Yeni test, eski kodda tam olarak beklenen şekilde FAIL veriyor. (Testte 15 çıkması normal: test `Ring<4>` kullandığı için 60/4 = 15; cihazdaki `Ring<8>` ile aynı kök neden 60/8 = 7,5 üretiyordu.)

## Temizlik

Kullandığım geçici dosyalar (eski kod kopyası, derleme çıktıları) silindi; projede yalnızca iki kaynak değişikliği kaldı. Testi isterseniz kendiniz şöyle tekrar çalıştırabilirsiniz:

```
g++ -std=c++17 -Wall -Isrc tests\test_ring.cpp -o test_ring.exe
test_ring.exe
```