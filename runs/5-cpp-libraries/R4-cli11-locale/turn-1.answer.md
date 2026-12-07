## Yapılan değişiklikler

Kök neden: CLI11'in sayısal ayrıştırma/üretme yolları küresel C++ locale'ine (ve isimli locale'lerde `setlocale` üzerinden LC_NUMERIC'e) bağlıydı. Komut satırı ve config dosyalarının `.` kullandığı sözleşmesiyle çelişen şu noktalar düzeltildi:

**`include/CLI/TypeTools.hpp`**
- `from_stream`: ayrıştırma akışına `std::locale::classic()` imbue edildi → tüm stream-tabanlı dönüşümler (complex, wrapper, container, `is_istreamable` tipler) locale'den bağımsız.
- `to_string` (