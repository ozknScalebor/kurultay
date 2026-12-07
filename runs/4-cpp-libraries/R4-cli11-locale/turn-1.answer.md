İSTENEN: Global C++ locale'i virgül ondalık ayırıcılı olunca (std::locale::global ya da setlocale yoluyla) CLI11'in sayısal seçenekleri bozuluyordu; komut satırı/config her zaman '.' kullanmalıydı. Düzeltme + test istendi.

BULDUKLARIM (hata zinciri, dört ayrı kusur):
1) Sum politikası: include/CLI/impl/TypeTools_inl.hpp'de sum_string_vector toplamı `std::ostringstream` ile yazıyordu → global locale virgüllüyse çıktı "3,75" oluyor; bu tekrar lexical_cast'e girince C locale'inin (`strtold`) virgü