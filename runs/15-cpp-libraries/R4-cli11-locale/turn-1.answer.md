## Yaptığım değişiklik

Global C++ locale'i virgül ondalık ayırıcı kullandığında CLI11'in sayısal seçenekleri bozuluyordu (repro: `--val=1.25 --val=2.5` Sum politikasıyla `375` üretiyor, toplam `"3,75"` yazıyor, config `"val=\"3,75\""` üretiyordu). Kök neden üç katmanlıydı ve hepsi düzeltildi:

**Kütüphane (locale'den bağımsız sayısal değerler):**
1. `include/CLI/impl/TypeTools_inl.hpp` — `sum_string_vector` toplamı yazarken `std::locale::classic()` imbue ediyor; toplamlar hep `"3.75"` biçiminde