g++ mevcut. Şimdi hatayı yakalayan testleri ekliyorum (kısmen dolu halka durumu):

Düzeltildi: `src/ring.hpp:25` artık `sum / count_` ile bölüyor.

Testlere üç durum eklendi (`tests/test_ring.cpp`): kısmen dolu halka (10, 20, 30 → 20 beklenen), halka tam dolarken ve tek örnek. Eski testler de yerinde.

g++ ile derlenip çalıştırıldı — **8 testin hepsi geçti**, "all tests passed". Derleme çıktısı geçici klasördeydi, projeye ekstra dosya bırakılmadı.